import { describe, expect, it } from 'vitest';
import { formatEditorTimestamp, inspectBeatmapIssues } from '@/editor/beatmap/mascotInspector';
import type { HitObject, TimingPointRow } from '@/editor/beatmap/types';

function makeTiming(overrides: Partial<TimingPointRow>): TimingPointRow {
  return {
    time: 1000,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
    ...overrides,
  };
}

function makeCircle(id: string, time: number, x = 256, y = 192): HitObject {
  return {
    kind: 'circle',
    id,
    x,
    y,
    time,
    newCombo: false,
    comboOffset: 0,
    hitSound: { whistle: false, finish: false, clap: false },
    hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0 },
  };
}

describe('十云编辑器谱面问题检查器', () => {
  it('检测绿线重叠，但不误报同一时刻的红线+绿线', () => {
    const issues = inspectBeatmapIssues({
      timingPoints: [
        makeTiming({ time: 1000, uninherited: true, beatLength: 400 }),
        makeTiming({ time: 1000, uninherited: false, beatLength: -100 }),
        makeTiming({ time: 2000, uninherited: false, beatLength: -100 }),
        makeTiming({ time: 2000.2, uninherited: false, beatLength: -50 }),
      ],
      objects: [makeCircle('o1', 1000)],
      offscreenObjects: [],
    });

    expect(issues.map((i) => i.kind)).toEqual(['overlapping-green-lines']);
    expect(issues[0].count).toBe(1);
    expect(issues[0].firstTimeMs).toBe(2000);
    expect(formatEditorTimestamp(2000)).toBe('00:02:000');
  });

  it('检测超屏物件、重叠物件与缺少首条红线，且不误报 volume=0 或常见的 5% 静音绿线', () => {
    const issues = inspectBeatmapIssues({
      timingPoints: [
        makeTiming({ time: 500, uninherited: false, beatLength: -100, volume: 0 }),
        makeTiming({ time: 1000, uninherited: true, beatLength: 400, volume: 5 }),
      ],
      objects: [
        makeCircle('a', 1000, 100, 100),
        makeCircle('b', 1001, 101, 101),
        makeCircle('c', 1500, 700, 192),
      ],
      offscreenObjects: [{ id: 'c', time: 1500 }],
    });

    expect(issues.map((i) => i.kind)).toEqual([
      'offscreen-objects',
      'overlapping-objects',
      'missing-red-line',
    ]);
    expect(issues.find((i) => i.kind === 'offscreen-objects')?.firstObjectId).toBe('c');
    expect(issues.find((i) => i.kind === 'missing-red-line')?.firstTimeMs).toBe(500);
  });

  it('正常谱面（含 5% 常见绿线音量）不产生误报', () => {
    const issues = inspectBeatmapIssues({
      timingPoints: [
        makeTiming({ time: 0, uninherited: true, beatLength: 400, volume: 0 }),
        makeTiming({ time: 1000, uninherited: false, beatLength: -100, volume: 5 }),
        makeTiming({ time: 2000, uninherited: false, beatLength: -100, volume: 80 }),
      ],
      objects: [makeCircle('a', 1000, 100, 100), makeCircle('b', 1200, 200, 180)],
      offscreenObjects: [],
    });
    expect(issues).toEqual([]);
  });
});
