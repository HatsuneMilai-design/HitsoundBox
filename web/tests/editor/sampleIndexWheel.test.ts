import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { applySampleIndex } from '@/editor/hitsound/sampleIndexOps';
import {
  MAX_WHEEL_SECTORS,
  WHEEL_DEADZONE_RADIUS,
  buildSampleIndexWheelSlots,
  clampWheelCenter,
  hitTestWheelSector,
  sanitizePinnedSampleIndices,
  sanitizeSampleGroupNames,
} from '@/editor/hitsound/sampleIndexWheel';
import { setAdditionOps } from '@/editor/hitsound/soundEditOps';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { createProjectFile, parseProjectFile, serializeProjectFile } from '@/editor/persistence/projectFile';

describe('sampleIndexWheel pure geometry & slot builder', () => {
  it('places default #0 first, then pinned indices in order, then remaining beatmap groups ascending, capped at 8', () => {
    const groups = [1, 2, 4, 6, 7, 8, 9, 10].map((index) => ({
      index,
      files: [],
      usage: { timingPoints: 1, objects: 0 },
    }));
    const slots = buildSampleIndexWheelSlots(
      groups,
      { '0': '基础', '5': '钢琴', '2': '副歌鼓' },
      [5, 2, 5, -1, 99],
    );
    expect(slots).toHaveLength(MAX_WHEEL_SECTORS);
    expect(slots.map((s) => s.index)).toEqual([0, 5, 2, 99, 1, 4, 6, 7]);
    expect(slots[0]).toMatchObject({ index: 0, label: '基础', customName: '基础', isDefault: true, pinned: true });
    expect(slots[1]).toMatchObject({ index: 5, label: '钢琴', customName: '钢琴', pinned: true });
    expect(slots[2]).toMatchObject({ index: 2, label: '副歌鼓', customName: '副歌鼓', pinned: true, hasUsage: true });
    expect(slots[4]).toMatchObject({ index: 1, label: '序号 1', customName: null, pinned: false, hasUsage: true });
  });

  it('hitTestWheelSector returns null inside center deadzone or when sectorCount <= 0', () => {
    expect(hitTestWheelSector(50, 0, 0)).toBeNull();
    expect(hitTestWheelSector(0, 0, 4)).toBeNull();
    expect(hitTestWheelSector(WHEEL_DEADZONE_RADIUS - 1, 0, 8)).toBeNull();
    expect(hitTestWheelSector(0, -(WHEEL_DEADZONE_RADIUS - 1), 8)).toBeNull();
  });

  it('hitTestWheelSector maps top to sector 0 and proceeds clockwise for 4 and 8 sectors', () => {
    // 4 sectors: 0 = top, 1 = right, 2 = bottom, 3 = left
    expect(hitTestWheelSector(0, -80, 4)).toBe(0);
    expect(hitTestWheelSector(80, 0, 4)).toBe(1);
    expect(hitTestWheelSector(0, 80, 4)).toBe(2);
    expect(hitTestWheelSector(-80, 0, 4)).toBe(3);

    // 8 sectors: 0 = top, 1 = top-right, 2 = right, ..., 7 = top-left
    expect(hitTestWheelSector(0, -100, 8)).toBe(0);
    expect(hitTestWheelSector(70, -70, 8)).toBe(1);
    expect(hitTestWheelSector(100, 0, 8)).toBe(2);
    expect(hitTestWheelSector(70, 70, 8)).toBe(3);
    expect(hitTestWheelSector(0, 100, 8)).toBe(4);
    expect(hitTestWheelSector(-70, 70, 8)).toBe(5);
    expect(hitTestWheelSector(-100, 0, 8)).toBe(6);
    expect(hitTestWheelSector(-70, -70, 8)).toBe(7);
  });

  it('clampWheelCenter keeps wheel inside viewport bounds', () => {
    expect(clampWheelCenter(10, 20, 1280, 720, 148, 16)).toEqual({ x: 164, y: 164 });
    expect(clampWheelCenter(1270, 710, 1280, 720, 148, 16)).toEqual({ x: 1116, y: 556 });
    expect(clampWheelCenter(600, 350, 1280, 720, 148, 16)).toEqual({ x: 600, y: 350 });
  });

  it('sanitizes sampleGroupNames and pinnedSampleIndices', () => {
    expect(
      sanitizeSampleGroupNames({ '0': ' 默认 ', '2': '副歌', bad: 'x', '-1': 'neg', '3': '   ' }),
    ).toEqual({ '0': '默认', '2': '副歌' });
    expect(sanitizeSampleGroupNames({ '1': ' ' })).toBeUndefined();
    expect(sanitizePinnedSampleIndices([2, -1, 2, 1.5, 5, 0])).toEqual([2, 5, 0]);
    expect(sanitizePinnedSampleIndices(['a', -2])).toBeUndefined();
  });
});

describe('projectFile round-trip & single-undo armed sample index', () => {
  it('round-trips sampleGroupNames and pinnedSampleIndices through serialize/parseProjectFile', () => {
    const bm = createEmptyBeatmapData();
    bm.sampleGroupNames = { '0': '底鼓默认', '3': '钢琴高潮' };
    bm.pinnedSampleIndices = [3, 5];
    const file = createProjectFile({ beatmap: bm, formatVersion: 14, sampleMap: {} });
    const parsed = parseProjectFile(serializeProjectFile(file));
    expect(parsed.beatmap.sampleGroupNames).toEqual({ '0': '底鼓默认', '3': '钢琴高潮' });
    expect(parsed.beatmap.pinnedSampleIndices).toEqual([3, 5]);

    const dirtyRaw = JSON.parse(serializeProjectFile(file));
    dirtyRaw.beatmap.sampleGroupNames = { bad: 'x', '2': ' 有效 ', '4': '' };
    dirtyRaw.beatmap.pinnedSampleIndices = [-1, 2, 2, 'bad', 6];
    const cleaned = parseProjectFile(JSON.stringify(dirtyRaw));
    expect(cleaned.beatmap.sampleGroupNames).toEqual({ '2': '有效' });
    expect(cleaned.beatmap.pinnedSampleIndices).toEqual([2, 6]);
  });

  it('merges primary hitsound edit and applySampleIndex into one undo step', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [
      {
        time: 0,
        beatLength: 500,
        meter: 4,
        sampleSet: 'normal',
        sampleIndex: 0,
        volume: 100,
        uninherited: true,
        effects: 0,
      },
    ];
    const circle = createCircle({ x: 100, y: 100, time: 1000 });
    data.hitObjects = [circle];

    const bm = new EditorBeatmap(data);
    const history = new EditorHistory(bm);

    history.begin('切换 Addition');
    try {
      for (const cmd of setAdditionOps([circle], 'whistle', true)) {
        history.execute(cmd);
      }
      applySampleIndex(history, bm, [circle], 4);
    } finally {
      history.end();
    }

    expect(bm.getObject(circle.id)?.hitSound.whistle).toBe(true);
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(4);
    expect(history.undoLabel).toBe('切换 Addition');

    history.undo();
    expect(bm.getObject(circle.id)?.hitSound.whistle).toBe(false);
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(0);
    expect(history.canUndo).toBe(false);

    history.redo();
    expect(bm.getObject(circle.id)?.hitSound.whistle).toBe(true);
    expect(bm.controlPoints.samplePointAt(1005).sampleIndex).toBe(4);
  });
});

describe('armed index timing points', () => {
  const row = { time: 500, beatLength: -100, meter: 4, sampleSet: 'normal' as const, sampleIndex: 2, volume: 80, uninherited: false, effects: 0 };

  it.each([createCircle({ time: 1000, x: 0, y: 0 }), createSlider({ time: 1000, x: 0, y: 0 })])('restores #0 for $kind', (object) => {
    const bm = new EditorBeatmap({ ...createEmptyBeatmapData(), hitObjects: [object], timingPoints: [row] });
    const history = new EditorHistory(bm);
    expect(applySampleIndex(history, bm, [object], 0).inserted).toBe(1);
    expect(bm.controlPoints.rows).toContainEqual(expect.objectContaining({ time: object.time, uninherited: false, sampleIndex: 0 }));
    expect(bm.controlPoints.samplePointAt(object.time + 5, bm.data.general).sampleIndex).toBe(0);
    history.undo();
    expect(bm.controlPoints.samplePointAt(object.time + 5, bm.data.general).sampleIndex).toBe(2);
  });

  it('writes repeat and tail lines in one undo step', () => {
    const slider = createSlider({ time: 1000, x: 0, y: 0, spanCount: 2 });
    const bm = new EditorBeatmap({ ...createEmptyBeatmapData(), hitObjects: [slider], timingPoints: [row, { ...row, time: 1750 }] });
    const history = new EditorHistory(bm);
    const nodes = new Map([[slider.id, [2000, 1500, 1500]]]);
    expect(applySampleIndex(history, bm, [slider], 3, nodes).inserted).toBe(2);
    expect(bm.controlPoints.rows.filter((r) => !r.uninherited && r.sampleIndex === 3).map((r) => r.time)).toEqual([1500, 2000]);
    expect(bm.controlPoints.samplePointAt(1005, bm.data.general).sampleIndex).toBe(2);
    expect(applySampleIndex(history, bm, [slider], 3, nodes)).toMatchObject({ inserted: 0, updated: 0 });
    history.undo();
    expect(bm.controlPoints.rows.map((r) => r.time)).toEqual([500, 1750]);
  });
});
