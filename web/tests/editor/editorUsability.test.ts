import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle } from '@/editor/objects/hitObject';
import { EditorHistory } from '@/editor/history/history';
import { applySampleIndex } from '@/editor/hitsound/sampleIndexOps';
import { previewSampleIndex } from '@/editor/hitsound/sampleImpact';
import { describeSaveStatus, type SaveStatus } from '@/editor/persistence/saveStatus';

const red = (time: number, rest: Partial<TimingPointRow> = {}): TimingPointRow => ({ time, beatLength: 500, meter: 4, sampleSet: 'soft', sampleIndex: 0, volume: 70, uninherited: true, effects: 0, ...rest });
function fixture() {
  const data = createEmptyBeatmapData();
  data.timingPoints = [red(0), red(3000, { uninherited: false, beatLength: -100 })];
  data.hitObjects = [1000, 2000, 4000].map((time, i) => createCircle({ id: `c${i}`, x: 100, y: 100, time }));
  return new EditorBeatmap(data);
}

describe('序号影响范围预览', () => {
  it('显示直到下一个原控制点的整段，预览不改变模型或撤销栈', () => {
    const bm = fixture(), history = new EditorHistory(bm), before = structuredClone(bm.data);
    const impact = previewSampleIndex(bm, [bm.objects[0]], 3, 5000);
    expect(impact.ranges).toEqual([{ start: 1000, end: 3000 }]);
    expect(impact.changes.inserted).toBe(1);
    expect(bm.data).toEqual(before); expect(history.canUndo).toBe(false); expect(history.dirty).toBe(false);
    expect(applySampleIndex(history, bm, [bm.objects[0]], 3)).toEqual(impact.changes);
    expect(bm.controlPoints.samplePointAt(2005).sampleIndex).toBe(3);
    history.undo(); expect(bm.data).toEqual(before);
  });
  it('不连续选择跨原控制点时分别高亮；重复序号无伪范围', () => {
    const bm = fixture();
    expect(previewSampleIndex(bm, [bm.objects[0], bm.objects[2]], 3, 5000).ranges).toEqual([{ start: 1000, end: 3000 }, { start: 4000, end: 5001 }]);
    expect(previewSampleIndex(bm, bm.objects, 0, 5000).ranges).toEqual([]);
  });
  it('宽容窗口中间有绿线时，高亮从实际新增的查询时刻开始', () => {
    const bm = fixture(); bm.controlPoints.add(red(1003, { uninherited: false, beatLength: -100 }));
    expect(previewSampleIndex(bm, [bm.objects[0]], 3, 5000).ranges[0]).toEqual({ start: 1005, end: 3000 });
  });
});

describe('本机和云端保存状态', () => {
  const status: SaveStatus = { local: { projectId: 'p', revision: 4, at: 1 }, cloud: { projectId: 'p', revision: 4, at: 2, userId: 7 } };
  it('当前版本两端都有回执才显示已保存云端', () => {
    expect(describeSaveStatus(status, 'p', 4, 7, null).text).toBe('已保存云端');
    expect(describeSaveStatus(status, 'p', 5, 7, null).tone).toBe('pending');
    expect(describeSaveStatus({ ...status, local: { ...status.local!, revision: 5 } }, 'p', 5, 7, null).text).toContain('未同步');
  });
  it('切文件或账号不复用旧云端成功回执', () => {
    expect(describeSaveStatus(status, 'other', 4, 7, null).tone).toBe('pending');
    expect(describeSaveStatus(status, 'p', 4, 8, null).text).toContain('未同步');
    expect(describeSaveStatus(status, 'p', 4, null, null).text).toBe('已暂存本机');
  });
  it('上传失败后保留本机成功，重试期间明确显示进行中', () => {
    const failed = { ...status, cloud: { ...status.cloud!, error: '断网' } };
    expect(describeSaveStatus(failed, 'p', 4, 7, null)).toMatchObject({ text: '云端保存失败', tone: 'error' });
    expect(describeSaveStatus(failed, 'p', 4, 7, null).detail).toContain('已暂存本机');
    expect(describeSaveStatus({ ...status, cloud: { ...status.cloud!, pending: true } }, 'p', 4, 7, '正在存到云端…').tone).toBe('busy');
  });
  it('别的文件仍在上传时不把当前文件标成正在上传', () => {
    expect(describeSaveStatus({ ...status, cloud: { ...status.cloud!, projectId: 'other', pending: true } }, 'p', 4, 7, '正在存到云端…').text).toBe('本机已暂存 · 未同步');
  });
});
