// Phase 9：工程资产存取（音频/背景 blob + 内嵌样本，IndexedDB 同库新 store）。
// 内存后端覆盖逻辑；idb 结构（DB_VERSION bump + versionchange 惯例）由浏览器实测验证。

import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createMemoryBackend, EDITOR_DB_VERSION, ProjectAssetStore } from '@/editor/persistence/localStore';

function blob(tag: string): Blob {
  return new Blob([tag], { type: 'application/octet-stream' });
}

describe('ProjectAssetStore：音频与背景', () => {
  it('saveAudio → loadAudio 往返（含文件名）；不存在 → null', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    expect(await assets.loadAudio('p1')).toBeNull();
    await assets.saveAudio('p1', 'song.mp3', blob('AUDIO'));
    const got = await assets.loadAudio('p1');
    expect(got?.filename).toBe('song.mp3');
    expect(await got!.blob.text()).toBe('AUDIO');
  });

  it('重复保存覆盖（文件名更新）；工程间隔离', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveAudio('p1', 'a.mp3', blob('A'));
    await assets.saveAudio('p1', 'b.mp3', blob('B'));
    await assets.saveAudio('p2', 'c.mp3', blob('C'));
    expect((await assets.loadAudio('p1'))?.filename).toBe('b.mp3');
    expect((await assets.loadAudio('p2'))?.filename).toBe('c.mp3');
  });

  it('背景：saveBackground → loadBackground 往返', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    expect(await assets.loadBackground('p1')).toBeNull();
    await assets.saveBackground('p1', 'bg.jpg', blob('JPG'));
    expect((await assets.loadBackground('p1'))?.filename).toBe('bg.jpg');
  });
});

describe('ProjectAssetStore：内嵌样本', () => {
  it('save/list/load/delete；list 只列当前工程', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveEmbeddedSample('p1', 'kick.wav', blob('K'));
    await assets.saveEmbeddedSample('p1', 'tom.wav', blob('T'));
    await assets.saveEmbeddedSample('p2', 'other.wav', blob('O'));
    expect((await assets.listEmbeddedSamples('p1')).sort()).toEqual(['kick.wav', 'tom.wav']);
    expect(await assets.listEmbeddedSamples('p2')).toEqual(['other.wav']);
    expect(await (await assets.loadEmbeddedSample('p1', 'kick.wav'))!.text()).toBe('K');
    expect(await assets.loadEmbeddedSample('p1', 'nope.wav')).toBeNull();

    await assets.deleteEmbeddedSample('p1', 'kick.wav');
    expect(await assets.listEmbeddedSamples('p1')).toEqual(['tom.wav']);
  });
});

describe('ProjectAssetStore：级联删除', () => {
  it('deleteAllFor 清掉音频/背景/内嵌样本，不影响其他工程', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveAudio('p1', 'a.mp3', blob('A'));
    await assets.saveBackground('p1', 'bg.jpg', blob('J'));
    await assets.saveEmbeddedSample('p1', 'kick.wav', blob('K'));
    await assets.saveAudio('p2', 'c.mp3', blob('C'));
    await assets.saveEmbeddedSample('p2', 'other.wav', blob('O'));

    await assets.deleteAllFor('p1');
    expect(await assets.loadAudio('p1')).toBeNull();
    expect(await assets.loadBackground('p1')).toBeNull();
    expect(await assets.listEmbeddedSamples('p1')).toEqual([]);
    expect(await assets.loadAudio('p2')).not.toBeNull();
    expect(await assets.listEmbeddedSamples('p2')).toEqual(['other.wav']);
  });
});

describe('ProjectAssetStore：谱面集其余难度（2026-10-08 切换难度）', () => {
  it('saveDifficulty → loadDifficulty 往返（谱面 / 原文两种）；不存在 → null；工程间隔离', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    const beatmap = createEmptyBeatmapData();
    beatmap.metadata.version = 'Easy';
    await assets.saveDifficulty('p1', 'd1', { kind: 'beatmap', beatmap, formatVersion: 14, sampleMap: { k: 'k.wav' } });
    await assets.saveDifficulty('p1', 'd3', { kind: 'raw', text: 'osu file format v14' });
    const got = await assets.loadDifficulty('p1', 'd1');
    expect(got?.kind === 'beatmap' && got.beatmap.metadata.version).toBe('Easy');
    expect(got?.kind === 'beatmap' && got.sampleMap).toEqual({ k: 'k.wav' });
    expect(await assets.loadDifficulty('p1', 'd3')).toEqual({ kind: 'raw', text: 'osu file format v14' });
    expect(await assets.loadDifficulty('p1', 'd2')).toBeNull();
    expect(await assets.loadDifficulty('p2', 'd1')).toBeNull();
  });

  it('存取都是拷贝：保存后改源对象、读出后改返回值，都不影响库内记录', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    const beatmap = createEmptyBeatmapData();
    beatmap.metadata.version = 'Hard';
    await assets.saveDifficulty('p1', 'd1', { kind: 'beatmap', beatmap, formatVersion: 14, sampleMap: {} });
    beatmap.metadata.version = 'changed after save';
    const a = await assets.loadDifficulty('p1', 'd1');
    if (a?.kind === 'beatmap') a.beatmap.metadata.version = 'changed after load';
    const b = await assets.loadDifficulty('p1', 'd1');
    expect(b?.kind === 'beatmap' && b.beatmap.metadata.version).toBe('Hard');
  });

  it('背景按文件名取：主背景同名（不分大小写）→ 主背景；其余难度的背景 → saveBackgroundFile 存的那张；都没有 → null', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveBackground('p1', 'bg.jpg', blob('MAIN'));
    await assets.saveBackgroundFile('p1', 'easy.jpg', blob('EASY'));
    expect(await (await assets.loadBackgroundFile('p1', 'BG.jpg'))!.blob.text()).toBe('MAIN');
    const easy = await assets.loadBackgroundFile('p1', 'easy.jpg');
    expect(easy?.filename).toBe('easy.jpg');
    expect(await easy!.blob.text()).toBe('EASY');
    expect(await assets.loadBackgroundFile('p1', 'none.jpg')).toBeNull();
    expect((await assets.loadBackground('p1'))?.filename).toBe('bg.jpg'); // 主背景不受影响
  });

  it('deleteAllFor 一并清掉其余难度与其余背景，不影响其他工程', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveDifficulty('p1', 'd1', { kind: 'raw', text: 'x' });
    await assets.saveBackgroundFile('p1', 'easy.jpg', blob('E'));
    await assets.saveDifficulty('p2', 'd1', { kind: 'raw', text: 'y' });
    await assets.deleteAllFor('p1');
    expect(await assets.loadDifficulty('p1', 'd1')).toBeNull();
    expect(await assets.loadBackgroundFile('p1', 'easy.jpg')).toBeNull();
    expect(await assets.loadDifficulty('p2', 'd1')).toEqual({ kind: 'raw', text: 'y' });
  });
});

describe('idb 结构守护', () => {
  it('DB_VERSION 已 bump 到 6（v6 新增项目摘要索引；v2 新增 audio/backgrounds/embeddedSamples；v3 新增 difficulties；v4 新增 snapshots；v5 新增 extraFiles）', () => {
    expect(EDITOR_DB_VERSION).toBe(6);
  });
});
