import { afterEach, describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject } from '@/editor/beatmap/types';
import { EditorSelection } from '@/editor/core/selection';
import { EditorHistory } from '@/editor/history/history';
import { stackOffset } from '@/editor/core/stacking';
import { PlacementController } from '@/editor/input/tools';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { OBJECT_SNAP_RADIUS, ObjectSnapProvider, objectSnapShape, snapObjectTranslation, snapToNearbyObject, type ObjectSnapShape } from '@/editor/playfield/objectPositionSnap';

const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); });
function fixture(objects: HitObject[] = []) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 80, uninherited: true, effects: 0 }];
  const beatmap = new EditorBeatmap(data);
  objects.forEach(object => beatmap.addObject(object));
  const derived = new EditorDerivedState(beatmap, { formatVersion: 14 });
  const selection = new EditorSelection(beatmap);
  const history = new EditorHistory(beatmap);
  const provider = new ObjectSnapProvider(derived, selection);
  let time = 1000;
  let mode: 'editor' | 'gameplay' = 'editor';
  const placement = new PlacementController({ beatmap, history, getDivisor: () => 4, getPlayheadTime: () => time,
    getSliderMultiplier: () => beatmap.data.difficulty.sliderMultiplier,
    getPositionSnap: p => snapToNearbyObject(p, provider.getTargets(time, mode)),
  });
  placement.setEditMode('objects');
  cleanups.push(() => { selection.dispose(); derived.dispose(); });
  return { beatmap, derived, selection, history, provider, placement,
    setTime: (value: number) => { time = value; }, setMode: (value: typeof mode) => { mode = value; } };
}
const shape = (...points: Array<[number, number]>): ObjectSnapShape => ({ points: points.map(([x, y]) => ({ x, y })), offset: 0 });

describe('ppy物件重叠吸附', () => {
  it('半径严格小于6.4，使用二维距离，不把近似坐标当作已经重叠', () => {
    expect(OBJECT_SNAP_RADIUS).toBe(6.4);
    const target = [shape([0, 0])];
    expect(snapToNearbyObject({ x: 6.399, y: 0 }, target)).toEqual({ x: 0, y: 0 });
    expect(snapToNearbyObject({ x: 6.4, y: 0 }, target)).toBeNull();
    expect(snapToNearbyObject({ x: 4.6, y: 4.6 }, target)).toBeNull();
    expect(snapToNearbyObject({ x: 3, y: 4 }, target)).toEqual({ x: 0, y: 0 });
  });

  it('每个物件取最近吸附点；首个合格物件获选，结果为拷贝', () => {
    const target = shape([100, 100], [104, 100]);
    const point = snapToNearbyObject({ x: 103.5, y: 100 }, [target, shape([103.5, 100])])!;
    expect(point).toEqual({ x: 104, y: 100 });
    point.x = 999;
    expect(target.points[1].x).toBe(104);
  });

  it('堆叠位置用于命中，但最终准确返回未堆叠坐标', () => {
    expect(snapToNearbyObject({ x: 93, y: 94 }, [{ ...shape([100.25, 100.75]), offset: -8 }]))
      .toEqual({ x: 100.25, y: 100.75 });
  });

  it('滑条头和真实路径远端参与吸附：偶数折返也保留远端，不使用控制点尾或回到头的endPosition', () => {
    const slider = createSlider({ x: 100, y: 100, time: 1000, spanCount: 2,
      curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 300, y: 100 }], pixelLength: 80 });
    const s = fixture([slider]);
    const item = s.derived.objects[0];
    expect(item.endX).toBe(100);
    const points = objectSnapShape(item, s.derived.circleScale, 'editor', 14).points;
    expect(points).toEqual([{ x: 100, y: 100 }, { x: 180, y: 100 }]);
  });

  it('只添加直线折点与分段红点，不吸附不在曲线上的Bezier控制柄', () => {
    const bezier = createSlider({ x: 100, y: 100, time: 1000,
      curvePoints: [{ x: 100, y: 100, type: 'B' }, { x: 150, y: 200 }, { x: 200, y: 100 },
        { x: 200, y: 100 }, { x: 250, y: 0 }, { x: 300, y: 100 }], pixelLength: null });
    const s = fixture([bezier]);
    const points = objectSnapShape(s.derived.objects[0], s.derived.circleScale, 'editor', 14).points;
    expect(points).toEqual([{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 200, y: 100 }]);
    s.beatmap.setSliderGeometry(bezier.id, [{ x: 100, y: 100, type: 'L' }, { x: 150, y: 200 }, { x: 200, y: 100 }], null);
    expect(objectSnapShape(s.derived.objects[0], s.derived.circleScale, 'editor', 14).points)
      .toEqual([{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 200 }]);
  });

  it('转盘只提供固定中心，不改变转盘几何', () => {
    const spinner = createSpinner({ x: 0, y: 0, time: 1000, endTime: 1500 });
    const s = fixture([spinner]);
    expect(objectSnapShape(s.derived.objects[0], 1, 'editor', 14).points).toEqual([{ x: 256, y: 192 }]);
    expect(spinner).toMatchObject({ x: 0, y: 0 });
  });

  it('多选可由第二个物件及滑条尾点触发，整组只返回一个统一位移', () => {
    const sources = [shape([0, 0]), shape([100, 100], [200, 100])];
    expect(snapObjectTranslation(sources, { x: 8, y: 9 }, [shape([210.5, 108.25])]))
      .toEqual({ x: 10.5, y: 8.25 });
    expect(sources[1].points[1]).toEqual({ x: 200, y: 100 });
    expect(snapObjectTranslation(sources, { x: 25, y: 25 }, [shape([210.5, 108.25])])).toBeNull();
  });

  it('堆叠源也按原坐标得到精确平移，离开范围不维持旧吸附', () => {
    const source = [{ ...shape([100, 100]), offset: -8 }];
    expect(snapObjectTranslation(source, { x: 100, y: 100 }, [{ ...shape([200, 200]), offset: -8 }]))
      .toEqual({ x: 100, y: 100 });
    expect(snapObjectTranslation(source, { x: 130, y: 130 }, [shape([200, 200])])).toBeNull();
  });
});

describe('可见目标快照与失效', () => {
  it('只使用当前可见物件，排除整个选择；同数量换选择也刷新', () => {
    const a = createCircle({ x: 100, y: 100, time: 1000 });
    const b = createCircle({ x: 200, y: 100, time: 1100 });
    const s = fixture([a, b, createCircle({ x: 300, y: 100, time: 9000 })]);
    s.selection.select(a.id);
    const targets = s.provider.getTargets(1000, 'editor');
    expect(targets.map(t => t.points[0].x)).toEqual([200]);
    expect(s.provider.getTargets(1000, 'editor')).toBe(targets);
    s.selection.select(b.id);
    expect(s.provider.getTargets(1000, 'editor').map(t => t.points[0].x)).toEqual([100]);
    s.selection.setRange([a.id, b.id]);
    expect(s.provider.getTargets(1000, 'editor')).toEqual([]);
    s.selection.clear();
    expect(s.provider.getTargets(9000, 'editor').map(t => t.points[0].x)).toEqual([300]);
  });

  it('模型、模式、CS与换图更新快照，不复用旧几何或堆叠', () => {
    const a = createCircle({ x: 100, y: 100, time: 1000 });
    const b = createCircle({ x: 100, y: 100, time: 1100 });
    const s = fixture([a, b]);
    const before = s.provider.getTargets(1000, 'editor');
    const gameplay = s.provider.getTargets(1000, 'gameplay');
    expect(gameplay).not.toBe(before);
    expect(gameplay[0].offset).toBe(stackOffset(s.derived.objects[0].stackHeight, s.derived.circleScale));
    s.beatmap.setDifficultyField('cs', 8);
    const resized = s.provider.getTargets(1000, 'gameplay');
    expect(resized).not.toBe(gameplay);
    expect(OBJECT_SNAP_RADIUS).toBe(6.4);
    expect(resized[0].offset).toBe(stackOffset(s.derived.objects[0].stackHeight, s.derived.circleScale));
    s.beatmap.setObjectPosition(a.id, 120, 120);
    expect(s.provider.getTargets(1000, 'editor')[0].points[0]).toEqual({ x: 120, y: 120 });
    s.beatmap.replaceData(createEmptyBeatmapData());
    expect(s.provider.getTargets(1000, 'editor')).toEqual([]);
  });
});

describe('放置预览与提交共用吸附', () => {
  it('新圆预览和提交完全叠到旧圆，保持当前时间、同刻替换规则与一次撤销', () => {
    const target = createCircle({ x: 300.25, y: 250.75, time: 1000 });
    const s = fixture([target]);
    s.setTime(1500); s.placement.setTool('circle');
    s.placement.updateCursor(302, 252);
    expect(s.placement.getGhost()).toMatchObject({ x: target.x, y: target.y, time: 1500 });
    s.placement.primaryClick(302, 252);
    expect(s.beatmap.objects).toHaveLength(2);
    expect(s.beatmap.objects[1]).toMatchObject({ x: target.x, y: target.y, time: 1500 });
    s.history.undo(); expect(s.beatmap.objects).toEqual([target]);
    expect(s.history.canUndo).toBe(false);
    s.history.redo(); expect(s.beatmap.objects[1]).toMatchObject({ x: target.x, y: target.y });
  });

  it('滑条起点与后续游标／锚点使用同一吸附，保留原拍长策略', () => {
    const s = fixture([createCircle({ x: 300, y: 250, time: 1000 }), createCircle({ x: 200, y: 200, time: 1100 })]);
    s.setTime(1500); s.placement.setTool('slider');
    s.placement.primaryClick(302, 252);
    s.placement.updateCursor(202, 202);
    const ghost = s.placement.getGhost();
    expect(ghost).toMatchObject({ kind: 'slider', cursor: { x: 200, y: 200 } });
    if (ghost?.kind !== 'slider') throw new Error('missing slider');
    expect(ghost.curvePoints[0]).toMatchObject({ x: 300, y: 250 });
    s.placement.secondaryClick();
    expect(s.beatmap.objects[2]).toMatchObject({ x: 300, y: 250, pixelLength: ghost.pixelLength });
    s.history.undo(); expect(s.beatmap.objects).toHaveLength(2);
  });

  it('圆圈可吸附偶数折返滑条远端；离开目标、时间窗与音效专注后无残留', () => {
    const slider = createSlider({ x: 100, y: 100, time: 1000, spanCount: 2,
      curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }], pixelLength: 80 });
    const s = fixture([slider]);
    s.placement.setTool('circle'); s.placement.updateCursor(182, 102);
    expect(s.placement.getGhost()).toMatchObject({ x: 180, y: 100 });
    s.placement.updateCursor(190, 110);
    expect(s.placement.getGhost()).toMatchObject({ x: 190, y: 110 });
    s.setTime(9000); s.placement.updateCursor(182, 102);
    expect(s.placement.getGhost()).toMatchObject({ x: 182, y: 102 });
    s.placement.setEditMode('sound');
    expect(s.placement.getGhost()).toBeNull();
    expect(s.placement.primaryClick(182, 102)).toBe('ignored');
    expect(s.history.canUndo).toBe(false);
  });

  it('保留放置边界；不因吸附导入的越界物件把新物件放到场外', () => {
    const s = fixture([createCircle({ x: -2, y: 100, time: 1000 })]);
    s.placement.setTool('circle'); s.placement.updateCursor(-1, 100);
    expect(s.placement.getGhost()).toMatchObject({ x: 0, y: 100 });
  });
});
