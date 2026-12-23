// 谱面附带文件原样保留（2026-10-09 整蛊图 nora2r - B.B.K.K.B.K.K. 排查：包里 13 张谱面皮肤图——透明缩圈 / 光标 /
// 判定字 / 滑条球等——导入时被静默丢掉，重新导出后玩起来完全变样）。
// 图片（png / jpg）与 storyboard（.osb）原样保留：随本机缓存、云端存档、导出 .osz 一起走，导入报告列出；
// 其余类型照旧忽略并写进报告；数量 / 单个 / 总大小有上限；导出时路径里的 .. / 绝对路径被清掉，同名冲突不改名（osu! 按名查找）。

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { buildCloudBundle, downloadCloudSave, sha256Hex, uploadCloudBundle, writeRestoredFile } from '@/editor/cloud/cloudBundle';
import type { CloudApi, CloudSaveDetail } from '@/editor/cloud/cloudApi';
import { buildOsz } from '@/editor/export/oszExport';
import { parseOsu } from '@/editor/import/osuParser';
import { importOsz, pickPassthroughFiles, unzipOsz } from '@/editor/import/oszImport';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';

const osuText = (bg = 'bg.jpg', version = 'Hard') =>
  [
    'osu file format v14',
    '[General]',
    'AudioFilename: song.mp3',
    'Mode: 0',
    '[Metadata]',
    'Title:T',
    'Artist:A',
    'Creator:C',
    `Version:${version}`,
    '[Difficulty]',
    'CircleSize:4',
    '[Events]',
    `0,0,"${bg}",0,0`,
    '[TimingPoints]',
    '0,500,4,2,0,0,1,0',
    '[HitObjects]',
    '256,192,1000,1,0,0:0:0:0:',
  ].join('\n');

const bytes = (tag: string, len = 8) => {
  const b = new Uint8Array(len);
  for (let i = 0; i < len; i++) b[i] = tag.charCodeAt(i % tag.length);
  return b;
};

describe('导入：附带文件原样保留', () => {
  it('皮肤图（含子目录）与 storyboard 保留路径和字节，报告列出；背景图不重复；其他类型忽略并写进报告', async () => {
    const osz = zipSync({
      'a [Hard].osu': strToU8(osuText('bg.jpg', 'Hard')),
      'b [Easy].osu': strToU8(osuText('easy.jpg', 'Easy')),
      'song.mp3': bytes('A'),
      'bg.jpg': bytes('J'),
      'easy.jpg': bytes('E'),
      'approachcircle.png': bytes('P', 740),
      'SB/star.png': bytes('S'),
      'story.osb': strToU8('[Events]\n'),
      'readme.txt': bytes('T'),
      'tool.exe': bytes('X'),
    });
    const result = await importOsz(unzipOsz(osz), { difficultyEntry: 'a [Hard].osu' });
    expect(result.extraFiles.map((f) => f.filename)).toEqual(['SB/star.png', 'approachcircle.png', 'story.osb']);
    expect(result.extraFiles.find((f) => f.filename === 'approachcircle.png')?.bytes).toEqual(bytes('P', 740));
    expect(result.report.extraFiles).toEqual([
      { filename: 'SB/star.png', size: 8 },
      { filename: 'approachcircle.png', size: 740 },
      { filename: 'story.osb', size: 9 },
    ]);
    const u = result.report.unsupported.join('\n');
    expect(u).toContain('readme.txt');
    expect(u).toContain('tool.exe');
    expect(u).toMatch(/story\.osb.*原样保留/);
  });

  it('上限：超过个数 / 单个太大 / 总量超了 → 多出来的忽略并说明原因', () => {
    const entries: Record<string, Uint8Array> = {
      'a.png': bytes('a', 10),
      'b.png': bytes('b', 10),
      'big.png': bytes('c', 50),
      'c.png': bytes('d', 10),
    };
    const r = pickPassthroughFiles(entries, Object.keys(entries), { maxFiles: 2, maxFileBytes: 40, maxTotalBytes: 1000 });
    expect(r.kept.map((f) => f.filename)).toEqual(['a.png', 'b.png']);
    expect(r.ignored.map((f) => f.filename).sort()).toEqual(['big.png', 'c.png']);
    const t = pickPassthroughFiles(entries, ['a.png', 'b.png', 'c.png'], { maxFiles: 10, maxFileBytes: 40, maxTotalBytes: 25 });
    expect(t.kept.map((f) => f.filename)).toEqual(['a.png', 'b.png']);
    expect(t.ignored[0].reason).toMatch(/总/);
  });
});

describe('导出：附带文件随包', () => {
  const beatmap = () => parseOsu(osuText()).data;
  const files: Record<string, Uint8Array> = {
    'approachcircle.png': bytes('P'),
    'SB/star.png': bytes('S'),
    '../../evil.png': bytes('E'),
    'C:\\Windows\\..\\skin\\hit0.png': bytes('H'),
    'song.mp3': bytes('Z'),
  };

  it('原名（含子目录）原样入包；.. 与绝对路径清掉；与已占用名冲突 → 跳过记录、不改名', async () => {
    const r = await buildOsz({
      beatmap: beatmap(),
      sampleMap: {},
      audio: { filename: 'song.mp3', bytes: bytes('AUDIO') },
      background: { filename: 'bg.jpg', bytes: bytes('BG') },
      fetchSample: async () => bytes('x'),
      extraFiles: Object.keys(files),
      loadExtraFile: async (name) => files[name] ?? null,
    });
    const z = unzipSync(r.bytes);
    expect(z['approachcircle.png']).toEqual(bytes('P'));
    expect(z['SB/star.png']).toEqual(bytes('S'));
    expect(z['evil.png']).toEqual(bytes('E'));
    expect(z['C/Windows/skin/hit0.png']).toEqual(bytes('H')); // 反斜杠也分段、盘符冒号被净化、.. 去掉
    expect(Object.keys(z).some((n) => n.includes('..'))).toBe(false);
    expect(strFromU8(z['song.mp3'])).toBe(strFromU8(bytes('AUDIO'))); // 音频没被附带文件顶掉
    expect(r.report.skipped.some((s) => s.name === 'song.mp3' && /同名/.test(s.reason))).toBe(true);
  });
});

describe('本机缓存与云端存档', () => {
  function fakeServer() {
    const blobs = new Map<string, Blob>();
    const saves: CloudSaveDetail[] = [];
    const api: CloudApi = {
      async listSaves() {
        return { saves: [], usedBytes: 0, capBytes: 1 };
      },
      async getSave(id) {
        return saves.find((s) => s.id === id)!;
      },
      async deleteSave() { return { deletedLastVersion: true }; },
      async deleteFile() { return { deletedCount: 0 }; },
      async missingBlobs(shas) {
        return shas.filter((s) => !blobs.has(s));
      },
      async putBlob(sha, blob) {
        if ((await sha256Hex(blob)) !== sha) throw new Error('hash mismatch');
        blobs.set(sha, blob);
      },
      async createSave(body) {
        const save: CloudSaveDetail = { id: `s${saves.length + 1}`, fileKey: body.fileKey, name: body.name, size: 0, createdAt: 1, manifest: body.manifest, blobs: body.blobs };
        saves.push(save);
        return { save, unchanged: false };
      },
      async getBlob(sha) {
        return blobs.get(sha)!;
      },
    };
    return { api, blobs };
  }
  const rec = (): StoredProject => ({
    id: 'p1',
    version: 1,
    name: 'A - T [Hard]',
    beatmap: createEmptyBeatmapData(),
    formatVersion: 14,
    sampleMap: {},
    audioRef: null,
    embeddedSamples: [],
    extraFiles: ['approachcircle.png', 'SB/star.png'],
    difficultySet: null,
    createdAt: 1,
    updatedAt: 2,
  });

  it('资产存取与级联删除', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveExtraFile('p1', 'SB/star.png', new Blob(['S']));
    await assets.saveExtraFile('p2', 'SB/star.png', new Blob(['other']));
    expect(await (await assets.loadExtraFile('p1', 'SB/star.png'))!.text()).toBe('S');
    await assets.deleteAllFor('p1');
    expect(await assets.loadExtraFile('p1', 'SB/star.png')).toBeNull();
    expect(await (await assets.loadExtraFile('p2', 'SB/star.png'))!.text()).toBe('other');
  });

  it('云端：清单带上附带文件，读回写进新的本机缓存', async () => {
    const backend = createMemoryBackend();
    const assets = new ProjectAssetStore(backend);
    await assets.saveExtraFile('p1', 'approachcircle.png', new Blob(['P']));
    await assets.saveExtraFile('p1', 'SB/star.png', new Blob(['S']));
    const bundle = await buildCloudBundle(rec(), assets);
    expect(bundle.manifest.extraFiles?.map((f) => f.filename)).toEqual(['approachcircle.png', 'SB/star.png']);
    const srv = fakeServer();
    const { save } = await uploadCloudBundle(srv.api, bundle, { fileKey: 'p1', name: 'n' });
    const restored = await downloadCloudSave(srv.api, save.id);
    const backend2 = createMemoryBackend();
    const assets2 = new ProjectAssetStore(backend2);
    await writeRestoredFile(new EditorProjectStore(backend2), assets2, restored);
    expect(await (await assets2.loadExtraFile('p1', 'SB/star.png'))!.text()).toBe('S');
    expect(await (await assets2.loadExtraFile('p1', 'approachcircle.png'))!.text()).toBe('P');
  });

  it('旧版云端存档（清单里没有 extraFiles）照常读回', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    const r = { ...rec(), extraFiles: undefined };
    const bundle = await buildCloudBundle(r, assets);
    const srv = fakeServer();
    const legacy = { ...bundle.manifest } as Record<string, unknown>;
    delete legacy.extraFiles;
    const blob = new Blob([JSON.stringify(legacy)], { type: 'application/json' });
    const sha = await sha256Hex(blob);
    await srv.api.putBlob(sha, blob);
    const { save } = await srv.api.createSave({ fileKey: 'p1', name: 'n', manifest: sha, blobs: [sha] });
    const restored = await downloadCloudSave(srv.api, save.id);
    expect(restored.extraFiles).toEqual([]);
  });
});
