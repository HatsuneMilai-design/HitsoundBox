import { describe, expect, it } from 'vitest';
import { BeatmapDecoder } from 'osu-parsers';
import {
  adjacentBookmark,
  closestBookmark,
  normalizeBookmarkTime,
  normalizeBookmarks,
  withBookmarkAdded,
  withBookmarkRemoved,
  withBookmarkToggled,
  withClosestBookmarkRemoved,
} from '@/editor/beatmap/bookmarks';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { SetBookmarksCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { parseOsu } from '@/editor/import/osuParser';
import { serializeOsu } from '@/editor/export/osuWriter';
import { createProjectFile, parseProjectFile, serializeProjectFile } from '@/editor/persistence/projectFile';
import { createCircle } from '@/editor/objects/hitObject';
import { buildCloudBundle, downloadCloudSave } from '@/editor/cloud/cloudBundle';
import { createMemoryBackend, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';

describe('标准书签时间与增删', () => {
  it('取最近整数毫秒，拒绝非有限值及超出 osu! Int32 的时间', () => {
    expect(normalizeBookmarkTime(1500.6)).toBe(1501);
    expect(normalizeBookmarkTime(1500.4)).toBe(1500);
    expect(normalizeBookmarkTime(-0.1)).toBe(0);
    expect(normalizeBookmarkTime(-2147483648)).toBe(-2147483648);
    expect(normalizeBookmarkTime(2147483647)).toBe(2147483647);
    for (const time of [NaN, Infinity, -Infinity, 2147483648, -2147483649]) {
      expect(normalizeBookmarkTime(time)).toBeNull();
    }
  });

  it('排序去重，保留旧图合法负时间，输入数组不变', () => {
    const source = [2500, 1000.1, 1000, -10, NaN];
    expect(normalizeBookmarks(source)).toEqual([-10, 1000, 2500]);
    expect(source).toEqual([2500, 1000.1, 1000, -10, NaN]);
  });

  it('同一毫秒重复添加只有一条，删除匹配的整毫秒而不误删相邻书签', () => {
    const added = withBookmarkAdded([1001, 3000], 1000.6);
    expect(added).toEqual([1001, 3000]);
    expect(withBookmarkRemoved([1001, 1002, 3000], 1000.6)).toEqual([1002, 3000]);
    expect(withBookmarkRemoved(added, NaN)).toEqual(added);
  });

  it('前后跳转排除当前位置，到边界不循环；小数时钟仍能找到邻近书签', () => {
    const bookmarks = [3000, 1000, 2000];
    expect(adjacentBookmark(bookmarks, 2000, -1)).toBe(1000);
    expect(adjacentBookmark(bookmarks, 2000, 1)).toBe(3000);
    expect(adjacentBookmark(bookmarks, 2000.1, -1)).toBe(2000);
    expect(adjacentBookmark(bookmarks, 1999.9, 1)).toBe(2000);
    expect(adjacentBookmark(bookmarks, 1000, -1)).toBeNull();
    expect(adjacentBookmark(bookmarks, 3000, 1)).toBeNull();
    expect(adjacentBookmark([], 1000, 1)).toBeNull();
    expect(adjacentBookmark(bookmarks, NaN, 1)).toBeNull();
  });

  it('切换当前时刻书签与移除最近书签（对齐 ppy）', () => {
    const added = withBookmarkToggled([1000, 3000], 2000.4);
    expect(added).toEqual({ bookmarks: [1000, 2000, 3000], added: true, time: 2000 });
    const removed = withBookmarkToggled(added.bookmarks, 2000.2);
    expect(removed).toEqual({ bookmarks: [1000, 3000], added: false, time: 2000 });
    expect(closestBookmark([1000, 3000], 2000)).toBe(1000);
    expect(closestBookmark([1000, 3000], 2100)).toBe(3000);
    expect(withClosestBookmarkRemoved([1000, 3000], 2100)).toEqual({ bookmarks: [1000], removed: 3000 });
    expect(withClosestBookmarkRemoved([], 500)).toEqual({ bookmarks: [], removed: null });
  });
});

describe('书签模型与历史', () => {
  it('真实变更只发书签事件，保留数组身份，无变化不重发', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const original = bm.data.editor.bookmarks;
    const seen: string[] = [];
    bm.subscribe((event) => seen.push(event.type));
    expect(bm.setBookmarks([3000, 1000, 1000])).toBe(true);
    expect(bm.data.editor.bookmarks).toBe(original);
    expect(bm.data.editor.bookmarks).toEqual([1000, 3000]);
    expect(bm.setBookmarks([3000, 1000])).toBe(false);
    expect(seen).toEqual(['bookmarks-changed']);
  });

  it('替换难度发书签事件，订阅方能读到新难度书签', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    bm.setBookmarks([1000]);
    const next = createEmptyBeatmapData();
    next.editor.bookmarks = [5000];
    const seen: number[][] = [];
    bm.subscribe((event) => {
      if (event.type === 'bookmarks-changed') seen.push([...bm.data.editor.bookmarks]);
    });
    bm.replaceData(next);
    expect(seen).toEqual([[5000]]);
  });

  it('增删可撤销重做，命令复制输入，不随外部数组改变且不触及物件', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    bm.addObject(createCircle({ id: 'bookmarked-object', x: 20, y: 40, time: 1000 }));
    const object = structuredClone(bm.objects[0]);
    const history = new EditorHistory(bm);
    const from = [1000];
    const to = [1000, 2000];
    bm.setBookmarks(from);
    const command = new SetBookmarksCommand(from, to, '添加书签');
    from.push(9000);
    to.push(10000);
    history.execute(command);
    expect(bm.data.editor.bookmarks).toEqual([1000, 2000]);
    expect(history.undoLabel).toBe('添加书签');
    expect(history.dirty).toBe(true);
    history.undo();
    expect(bm.data.editor.bookmarks).toEqual([1000]);
    history.redo();
    expect(bm.data.editor.bookmarks).toEqual([1000, 2000]);
    history.execute(new SetBookmarksCommand(bm.data.editor.bookmarks, [2000], '删除书签'));
    expect(bm.data.editor.bookmarks).toEqual([2000]);
    history.undo();
    expect(bm.data.editor.bookmarks).toEqual([1000, 2000]);
    expect(bm.objects).toEqual([object]);
  });
});

describe('书签导入、导出与工程持久化', () => {
  it('导入乱序重复书签时统一顺序，逐项坏值仍按既有 TryParse 语义跳过', () => {
    const { data } = parseOsu('osu file format v14\n[Editor]\nBookmarks: 3000, bad, 1000, 3000, 1000.5, -10\n');
    expect(data.editor.bookmarks).toEqual([-10, 1000, 3000]);
  });

  it('输出是标准 Bookmarks 整数列表，可被独立 osu 解析库读取，不改变传入模型', () => {
    const data = createEmptyBeatmapData();
    data.editor.bookmarks = [3000, 1000.6, 1001, -10, Infinity];
    const out = serializeOsu(data);
    expect(out).toContain('Bookmarks: -10,1001,3000');
    expect(new BeatmapDecoder().decodeFromString(out).editor.bookmarks).toEqual([-10, 1001, 3000]);
    expect(parseOsu(out).data.editor.bookmarks).toEqual([-10, 1001, 3000]);
    expect(data.editor.bookmarks).toEqual([3000, 1000.6, 1001, -10, Infinity]);
  });

  it('删光后不残留旧 Bookmarks 行，其余 Editor 设置保留', () => {
    const { data } = parseOsu('osu file format v14\n[Editor]\nBookmarks: 1000,2000\nBeatDivisor: 8\n');
    const bm = new EditorBeatmap(data);
    bm.setBookmarks([]);
    const out = serializeOsu(bm.data);
    expect(out).not.toContain('Bookmarks:');
    expect(parseOsu(out).data.editor).toMatchObject({ bookmarks: [], beatDivisor: 8 });
  });

  it('工程 JSON 与云快照保留书签及物件 ID，不要求重导 .osu', async () => {
    const data = createEmptyBeatmapData();
    data.editor.bookmarks = [1000, 2500];
    data.hitObjects = [createCircle({ id: 'ho_987', x: 20, y: 40, time: 1000 })];
    const project = createProjectFile({ beatmap: data, formatVersion: 14, sampleMap: {}, now: 1 });
    const roundTrip = parseProjectFile(serializeProjectFile(project));
    expect(roundTrip.beatmap.editor.bookmarks).toEqual([1000, 2500]);
    expect(roundTrip.beatmap.hitObjects[0].id).toBe('ho_987');
    const record: StoredProject = { ...roundTrip, id: 'bookmark-cloud-file' };
    const bundle = await buildCloudBundle(record, new ProjectAssetStore(createMemoryBackend()));
    const restored = await downloadCloudSave({
      getSave: async () => ({ id: 'save-1', fileKey: record.id, name: record.name, size: 0, createdAt: 1, manifest: bundle.manifestSha, blobs: [...bundle.blobs.keys()] }),
      getBlob: async (sha) => bundle.blobs.get(sha)!,
    }, 'save-1');
    expect(restored.record.beatmap.editor.bookmarks).toEqual([1000, 2500]);
    expect(restored.record.beatmap.hitObjects[0].id).toBe('ho_987');
  });
});
