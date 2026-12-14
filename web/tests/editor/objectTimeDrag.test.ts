import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { applyGeometryPreview } from '@/editor/playfield/geometryEditing';
import { MoveObjectTimesCommand, objectTimeDragDelta, previewObjectTimes } from '@/editor/timeline/objectTimeDrag';

const reds = [{ time: 0, beatLength: 500, meter: 4 }, { time: 2000, beatLength: 400, meter: 4 }];
describe('物件轨时间拖动', () => {
  it.each([[4, 124, 125], [8, 90, 63], [1, 260, 500]])('按1/%i细分吸附到整数毫秒', (divisor, delta, expected) => {
    expect(objectTimeDragDelta(1000, 1000, delta, reds, divisor)).toBe(expected);
  });
  it('跨红线采用新段网格；无红线沿用显示网格的默认拍长；整组下界不逐个夹紧', () => {
    expect(objectTimeDragDelta(1500, 1000, 670, reds, 4)).toBe(700);
    expect(objectTimeDragDelta(1000, 1000, 180, [], 4)).toBe(250);
    expect(objectTimeDragDelta(1000, 100, -2000, reds, 4)).toBe(-100);
  });
  it('圆／滑条／转盘预览不写原件，保留声音、位置、滑条几何与转盘时长', () => {
    const originals = [createCircle({ time: 1000, x: 10, y: 20 }), createSlider({ time: 1250, pixelLength: 140, spanCount: 2 }), createSpinner({ time: 1500, endTime: 2300 })];
    const before = structuredClone(originals), preview = previewObjectTimes(originals, 125);
    expect(originals).toEqual(before);
    preview.forEach((object, i) => expect(object).toEqual({ ...before[i], time: before[i].time + 125, ...(object.kind === 'spinner' ? { endTime: 2425 } : {}) }));
  });
  it('同刻物件移走再撤销，原顺序和完整音效字段原样恢复；批量只派发一次', () => {
    const data = createEmptyBeatmapData();
    const a = createCircle({ time: 1000 }), b = createCircle({ time: 1000 }), spinner = createSpinner({ time: 1100, endTime: 1600 });
    data.hitObjects = [a, b, spinner];
    const beatmap = new EditorBeatmap(data), history = new EditorHistory(beatmap);
    const baseline = structuredClone(beatmap.data);
    let notifications = 0; beatmap.subscribeChanges(() => notifications++);
    history.execute(new MoveObjectTimesCommand(beatmap, [{ id: a.id, time: 1500 }, { id: spinner.id, time: 1600, endTime: 2100 }]));
    expect(notifications).toBe(1); expect(spinner.endTime - spinner.time).toBe(500);
    history.undo(); expect(beatmap.data).toEqual(baseline); expect(history.canUndo).toBe(false);
    history.redo(); expect(a.time).toBe(1500);
    history.setObjectEditingEnabled(false); expect(history.canUndo).toBe(false);
  });
  it('预览重新排序并更新圆／转盘终点，中央画布可见性按预览时间判断', () => {
    const data = createEmptyBeatmapData();
    const a = createCircle({ time: 1000 }), b = createCircle({ time: 2000 }), s = createSpinner({ time: 1200, endTime: 1800 });
    data.hitObjects = [a, b, s]; const beatmap = new EditorBeatmap(data), derived = new EditorDerivedState(beatmap);
    const preview = applyGeometryPreview(derived, { objects: previewObjectTimes([a, s], 3000) });
    expect(preview.map(item => item.object.time)).toEqual([2000, 4000, 4200]);
    expect(preview.map(item => item.time)).toEqual([2000, 4000, 4200]);
    const moved = preview.find(item => item.object.id === a.id)!;
    expect(beatmap.comboInfoOf(moved.object)).toEqual(beatmap.comboInfoOf(a));
    expect(beatmap.comboColourOf(moved.object)).toEqual(beatmap.comboColourOf(a));
    expect(preview.find(item => item.object.id === a.id)?.endTime).toBe(4000);
    expect(preview.find(item => item.object.id === s.id)?.endTime).toBe(4800);
    expect(derived.visibleAt(4000, 'editor', preview).map(item => item.object.id)).toContain(a.id);
    expect(derived.visibleAt(1000, 'editor', preview).map(item => item.object.id)).not.toContain(a.id);
    derived.dispose();
  });
});
