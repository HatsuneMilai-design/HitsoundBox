// 2026-10-08 谱面集难度切换：beatmap/difficultySet.ts 纯函数。
// 对照 ppy lazer Editor.createDifficultySwitchMenu / groupedOrderedBeatmaps / DifficultyMenuItem：
// 按游戏模式分组、组内按难度排序（lazer = 星级；本站无星级计算，以物件数近似）、当前难度打勾不可点、
// 空难度名显示 (unnamed)；切换时谱面音效文件表随谱面集走（lazer 文件属于 BeatmapSet）。

import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';
import {
  computeDifficultyRatingSignature,
  difficultyDisplayName,
  difficultyMenuGroups,
  difficultySwitchDisabledReason,
  orderedDifficultyGroups,
  prepareSwitchTarget,
  refreshCurrentEntry,
  type DifficultyEntry,
  type DifficultySet,
} from '@/editor/beatmap/difficultySet';

function entry(id: string, version: string, objectCount: number, mode = 0): DifficultyEntry {
  return { id, version, mode, objectCount, filename: `${version}.osu` };
}

function dataWith(version: string, objects: number): EditorBeatmapData {
  const d = createEmptyBeatmapData();
  d.metadata.version = version;
  d.hitObjects = Array.from({ length: objects }, (_, i) => ({
    id: `o${i}`,
    kind: 'circle',
    x: 256,
    y: 192,
    time: i * 100,
    newCombo: false,
    comboSkip: 0,
    hitSound: 0,
    hitSample: { normalSet: 0, additionSet: 0, index: 0, volume: 0 },
  })) as unknown as EditorBeatmapData['hitObjects'];
  return d;
}

describe('difficultyDisplayName', () => {
  it('空难度名 → (unnamed)（lazer DifficultyMenuItem）', () => {
    expect(difficultyDisplayName('')).toBe('(unnamed)');
    expect(difficultyDisplayName('Insane')).toBe('Insane');
  });
});

describe('orderedDifficultyGroups：按模式分组、组内按难度排序', () => {
  it('osu!standard 组在前；组内物件数从少到多（近似星级），同数按难度名', () => {
    const groups = orderedDifficultyGroups([
      entry('d1', 'Insane', 600),
      entry('d2', 'Taiko Oni', 500, 1),
      entry('d3', 'Easy', 120),
      entry('d4', 'Normal', 300),
      entry('d5', 'Hard B', 450),
      entry('d6', 'Hard A', 450),
      entry('d7', 'Mania 4K', 900, 3),
    ]);
    expect(groups.map((g) => g.map((e) => e.version))).toEqual([
      ['Easy', 'Normal', 'Hard A', 'Hard B', 'Insane'],
      ['Taiko Oni'],
      ['Mania 4K'],
    ]);
  });

  it('空列表 → 无分组', () => {
    expect(orderedDifficultyGroups([])).toEqual([]);
  });

  it('有星数时按星数升序排列，未评分难度排在已评分之后并回退按物件数排序', () => {
    const groups = orderedDifficultyGroups([
      { ...entry('d1', 'Normal', 400), stars: 2.17 },
      { ...entry('d2', 'Hard', 250), stars: 3.6 },
      entry('d3', 'Unrated B', 120),
      entry('d4', 'Unrated A', 50),
      { ...entry('d5', 'Insane', 180), stars: 4.75 },
    ]);
    expect(groups.map((g) => g.map((e) => e.version))).toEqual([
      ['Normal', 'Hard', 'Insane', 'Unrated A', 'Unrated B'],
    ]);
  });
});

describe('difficultySwitchDisabledReason', () => {
  it('当前难度不可点（lazer：选中项不挂 Action）', () => {
    expect(difficultySwitchDisabledReason(entry('d1', 'Hard', 10), 'd1')).toMatch(/当前/);
  });
  it('非 osu!standard 难度不可点（导出时原样保留）', () => {
    expect(difficultySwitchDisabledReason(entry('d2', 'Taiko', 10, 1), 'd1')).toMatch(/osu!standard/);
  });
  it('其余 osu!standard 难度可点', () => {
    expect(difficultySwitchDisabledReason(entry('d3', 'Easy', 10), 'd1')).toBeNull();
  });
});

describe('refreshCurrentEntry：保存时同步当前难度的名称 / 物件数', () => {
  const set: DifficultySet = { currentId: 'd1', entries: [entry('d1', 'Hard', 3), entry('d2', 'Easy', 1)] };

  it('有变化 → 新对象，只改当前项', () => {
    const next = refreshCurrentEntry(set, dataWith('Hard v2', 5));
    expect(next).not.toBe(set);
    expect(next.entries[0]).toMatchObject({ id: 'd1', version: 'Hard v2', objectCount: 5 });
    expect(next.entries[1]).toBe(set.entries[1]);
  });

  it('无变化 → 原对象（不触发重渲染）', () => {
    expect(refreshCurrentEntry(set, dataWith('Hard', 3))).toBe(set);
  });

  it('同步当前星数且未传星数时保留已有星数，传 null 时清除旧星数', () => {
    const rated: DifficultySet = {
      currentId: 'd1',
      entries: [{ ...entry('d1', 'Hard', 3), stars: 3.5 }, entry('d2', 'Easy', 1)],
    };
    expect(refreshCurrentEntry(rated, dataWith('Hard', 3)).entries[0].stars).toBe(3.5);
    const updated = refreshCurrentEntry(rated, dataWith('Hard', 3), 4.1);
    expect(updated.entries[0].stars).toBe(4.1);
    expect(refreshCurrentEntry(updated, dataWith('Hard', 3), 4.1)).toBe(updated);
    const cleared = refreshCurrentEntry(updated, dataWith('Hard', 0), null);
    expect('stars' in cleared.entries[0]).toBe(false);
  });
});

describe('computeDifficultyRatingSignature', () => {
  it('ignores metadata/hitsound changes and reacts to geometry, count, and difficulty changes', () => {
    const base = dataWith('Hard', 2);
    const sigBase = computeDifficultyRatingSignature(base);
    const hitsoundOnly = structuredClone(base);
    hitsoundOnly.metadata.version = 'Renamed';
    hitsoundOnly.hitObjects[0].hitSound = 4 as unknown as EditorBeatmapData['hitObjects'][0]['hitSound'];
    expect(computeDifficultyRatingSignature(hitsoundOnly)).toBe(sigBase);

    const moved = structuredClone(base);
    moved.hitObjects[0].x += 20;
    expect(computeDifficultyRatingSignature(moved)).not.toBe(sigBase);

    const harder = structuredClone(base);
    harder.difficulty.cs += 1;
    expect(computeDifficultyRatingSignature(harder)).not.toBe(sigBase);

    const emptied = dataWith('Hard', 0);
    expect(computeDifficultyRatingSignature(emptied)).not.toBe(sigBase);
  });
});

describe('prepareSwitchTarget：谱面音效文件表随谱面集走', () => {
  it('目标难度换用当前难度的文件表（深拷贝），谱面其余数据不动', () => {
    const current = dataWith('Hard', 1);
    current.sampleFiles = { 'soft-hitclap2': { kind: 'embedded', filename: 'soft-hitclap2.wav' } };
    const target = dataWith('Easy', 2);
    target.sampleFiles = {};
    const out = prepareSwitchTarget(target, current);
    expect(out.sampleFiles).toEqual(current.sampleFiles);
    expect(out.sampleFiles).not.toBe(current.sampleFiles);
    expect(out.metadata.version).toBe('Easy');
    expect(out.hitObjects).toHaveLength(2);
  });
});

describe('difficultyMenuGroups：难度菜单内容', () => {
  it('有谱面集：当前项按实时谱面刷新（物件数 / 名称），按模式分组排序', () => {
    const set: DifficultySet = { currentId: 'd1', entries: [entry('d1', 'Hard', 3), entry('d2', 'Easy', 1), entry('d3', 'Taiko', 9, 1)] };
    const m = difficultyMenuGroups(set, dataWith('Hard', 0));
    expect(m.currentId).toBe('d1');
    expect(m.groups.map((g) => g.map((e) => `${e.version}:${e.objectCount}`))).toEqual([['Hard:0', 'Easy:1'], ['Taiko:9']]);
  });

  it('单难度（裸 .osu / 旧工程，set = null）且有内容 → 只列当前难度', () => {
    const m = difficultyMenuGroups(null, dataWith('Solo', 2));
    expect(m.groups).toHaveLength(1);
    expect(m.groups[0]).toHaveLength(1);
    expect(m.groups[0][0]).toMatchObject({ id: m.currentId, version: 'Solo', mode: 0, objectCount: 2 });
  });

  it('空工程 → 没有难度', () => {
    expect(difficultyMenuGroups(null, createEmptyBeatmapData()).groups).toEqual([]);
  });

  it('菜单补全未评分当前难度和单难度星数，不覆盖已有有限星数', () => {
    const unratedSet: DifficultySet = {
      currentId: 'd1',
      entries: [entry('d1', 'Hard', 3), { ...entry('d2', 'Easy', 1), stars: 1.8 }],
    };
    const m1 = difficultyMenuGroups(unratedSet, dataWith('Hard', 3), 3.9);
    expect(m1.groups[0].map((e) => [e.version, e.stars])).toEqual([
      ['Easy', 1.8],
      ['Hard', 3.9],
    ]);

    const ratedSet: DifficultySet = {
      currentId: 'd1',
      entries: [{ ...entry('d1', 'Hard', 3), stars: 3.4 }],
    };
    const m2 = difficultyMenuGroups(ratedSet, dataWith('Hard', 3), 9.9);
    expect(m2.groups[0][0].stars).toBe(3.4);

    const solo = difficultyMenuGroups(null, dataWith('Solo', 2), 2.5);
    expect(solo.groups[0][0].stars).toBe(2.5);
  });
});
