import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildVolumeLaneNodes,
  createVolumeLaneCache,
  visibleVolumeLaneNodes,
  effectiveObjectVolume,
  pickVolumeLaneTargetIds,
  snapVolumePercent,
  normalizeVolumeStepPct,
  stepVolumeStepPct,
  VOLUME_STEP_MIN_PCT, VOLUME_STEP_MAX_PCT, VOLUME_STEP_DELTA_PCT,
  velocityFromLaneYStepped,
  volumePercentFromLaneY,
} from '@/editor/timeline/volumeLaneModel';

it('normalizes invalid and fractional steps and saturates both directions', () => {
  expect([VOLUME_STEP_MIN_PCT, VOLUME_STEP_MAX_PCT, VOLUME_STEP_DELTA_PCT]).toEqual([5, 50, 5]);
  expect([NaN, Infinity, -Infinity, -7, 7.49, 7.5, 33, 51].map(normalizeVolumeStepPct))
    .toEqual([5, 5, 5, 5, 5, 10, 35, 50]);
  expect(stepVolumeStepPct(13, 1)).toBe(20);
  expect(stepVolumeStepPct(13, -1)).toBe(10);
  expect(stepVolumeStepPct(50, 1)).toBe(50);
  expect(stepVolumeStepPct(0, -1)).toBe(5);
});

it('quantizes with normalized custom steps while retaining lane limits and MIDI defaults', () => {
  expect(snapVolumePercent(64, 20)).toBe(60);
  expect(snapVolumePercent(65, 9)).toBe(70);
  expect(snapVolumePercent(63, NaN)).toBe(65);
  expect(snapVolumePercent(0, 50)).toBe(5);
  expect(snapVolumePercent(100, 30)).toBe(100);
  expect(volumePercentFromLaneY(44, 116, 8, 25)).toBe(75);
  expect(volumePercentFromLaneY(8, 116, 8, 45)).toBe(100);
  expect(velocityFromLaneYStepped(44, 116)).toBe(0.65);
});

describe('volumeLaneModel（5% 步进音量映射与物件命中）', () => {
  it('snapVolumePercent 按 5% 步进夹紧在 5–100', () => {
    expect(snapVolumePercent(0)).toBe(5);
    expect(snapVolumePercent(7)).toBe(5);
    expect(snapVolumePercent(8)).toBe(10);
    expect(snapVolumePercent(62)).toBe(60);
    expect(snapVolumePercent(63)).toBe(65);
    expect(snapVolumePercent(104)).toBe(100);
    expect(snapVolumePercent(Number.NaN)).toBe(100);
  });

  it('volumePercentFromLaneY 与 velocityFromLaneYStepped 按 5% 步进转换画布坐标', () => {
    expect(volumePercentFromLaneY(0, 68, 8)).toBe(100);
    expect(volumePercentFromLaneY(8, 68, 8)).toBe(100);
    expect(volumePercentFromLaneY(60, 68, 8)).toBe(5);
    expect(volumePercentFromLaneY(68, 68, 8)).toBe(5);
    expect(volumePercentFromLaneY(34, 68, 8)).toBe(50);

    expect(velocityFromLaneYStepped(8, 68, 8)).toBe(1);
    expect(velocityFromLaneYStepped(34, 68, 8)).toBe(0.5);
    expect(velocityFromLaneYStepped(60, 68, 8)).toBe(0.05);
  });

  it('effectiveObjectVolume 在独立音量为 0 时继承时间点音量', () => {
    expect(effectiveObjectVolume(0, 75)).toBe(75);
    expect(effectiveObjectVolume(45, 75)).toBe(45);
    expect(effectiveObjectVolume(0, 2)).toBe(5);
  });

  it('pickVolumeLaneTargetIds 命中已选物件时返回全部选中，否则返回最近单个物件', () => {
    const items = [
      { id: 'a', time: 1000, volume: 0, inheritedVolume: 80, selected: true },
      { id: 'b', time: 1200, volume: 60, inheritedVolume: 80, selected: true },
      { id: 'c', time: 1500, volume: 0, inheritedVolume: 80, selected: false },
    ];
    expect(pickVolumeLaneTargetIds(items, 1004, 15)).toEqual(['a', 'b']);
    expect(pickVolumeLaneTargetIds(items, 1495, 15)).toEqual(['c']);
    expect(pickVolumeLaneTargetIds(items, 2000, 15)).toEqual([]);
  });
});

describe('volume lane nodes', () => {
  it('uses circle starts and spinner ends, preserving their sample volume', () => {
    const base = { time: 100, hitSample: { volume: 65 } };
    expect(buildVolumeLaneNodes([
      { object: { ...base, kind: 'circle', id: 'c' }, endTime: 100, spanDuration: 0 },
      { object: { ...base, kind: 'spinner', id: 'p' }, endTime: 350.6, spanDuration: 0 },
    ], new Set(['c']), new Set([351]))).toEqual([
      { id: 'c', objectId: 'c', time: 100, volume: 65, hasGreenLine: false, selected: true },
      { id: 'p', objectId: 'p', time: 350.6, volume: 65, hasGreenLine: true, selected: false },
    ]);
  });

  it('expands a repeating slider and resolves inheritance at each node', () => {
    const object = { kind: 'slider' as const, id: 's', time: 100, spanCount: 2, hitSample: { volume: 75 } };
    expect(buildVolumeLaneNodes([{ object, endTime: 301, spanDuration: 100.4 }],
      new Set(['s']), new Set([200]))).toEqual([
      { id: 's#0', objectId: 's', time: 100, volume: 0, hasGreenLine: false, selected: true },
      { id: 's#1', objectId: 's', time: 200.4, volume: 0, hasGreenLine: true, selected: true },
      { id: 's#2', objectId: 's', time: 301, volume: 0, hasGreenLine: false, selected: true },
    ]);
  });

  it('expands a single span to its head and tail', () => {
    const object = { kind: 'slider' as const, id: 's', time: 100, hitSample: { volume: 75 } };
    expect(buildVolumeLaneNodes([{ object, endTime: 200, spanDuration: 100 }],
      new Set(), new Set([200]))).toEqual([
      { id: 's#0', objectId: 's', time: 100, volume: 0, hasGreenLine: false, selected: false },
      { id: 's#1', objectId: 's', time: 200, volume: 0, hasGreenLine: true, selected: false },
    ]);
  });

  const sliderItems = [100, 200, 300].map((time, i) => ({
    id: `s#${i}`, objectId: 's', time, volume: 0, inheritedVolume: 80, selected: true,
  }));

  it('targets just the tail of a single selected slider', () => {
    expect(pickVolumeLaneTargetIds(sliderItems, 301, 12)).toEqual(['s#2']);
  });

  it('targets every selected node when a second object is selected', () => {
    const circle = { id: 'c', time: 500, volume: 40, inheritedVolume: 80, selected: true };
    expect(pickVolumeLaneTargetIds([...sliderItems, circle], 301, 12)).toEqual(['s#0', 's#1', 's#2', 'c']);
  });
});

it('reuses sorted nodes during playback and invalidates on data changes', () => {
  const selected = new Set<string>();
  const rows = [{ time: 500, uninherited: false }];
  const objects = [
    { object: { id: 's', kind: 'slider' as const, time: 100, spanCount: 2, hitSample: { volume: 0 } }, spanDuration: 400, endTime: 900 },
    { object: { id: 'c', kind: 'circle' as const, time: 300, hitSample: { volume: 0 } }, spanDuration: 0, endTime: 300 },
  ];
  const cache = createVolumeLaneCache(() => ({ objects, selected, rows }));
  const first = cache.getObjects();
  expect(first.map(n => n.time)).toEqual([100, 300, 500, 900]);
  expect(first[2].hasGreenLine).toBe(true);
  expect(cache.getObjects()).toBe(first);
  selected.add('c');
  cache.invalidateSelection();
  expect(cache.getObjects()[1].selected).toBe(true);
  rows.length = 0;
  objects[0].endTime = 950;
  cache.invalidate();
  expect(cache.getObjects()[2].hasGreenLine).toBe(false);
  expect(cache.getObjects()[3].time).toBe(950);
});

it('locates a closed interval including ties without scanning 200k nodes', () => {
  let reads = 0;
  const nodes = Array.from({ length: 200000 }, (_, i) => ({ get time() { reads++; return i >> 1; } }));
  expect(visibleVolumeLaneNodes(nodes, 50000, 50001).map(n => n.time)).toEqual([50000, 50000, 50001, 50001]);
  expect(reads).toBeLessThan(50);
  expect(visibleVolumeLaneNodes(nodes, -20, -1)).toEqual([]);
});

it('queries inherited volume at the fractional slider node time plus leniency', () => {
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  expect(source).toContain('getInheritedVolume={laneInheritedVolume}');
  const callback = source.split('const laneInheritedVolume = useCallback(')[1]
    .split(', [beatmap]);')[0].replace('(time: number)', '(time)');
  const beatmap = { data: { general: {} }, controlPoints: { samplePointAt: (t: number) => ({ volume: t < 106 ? 35 : 90 }) } };
  const getVolume = new Function('beatmap', 'CONTROL_POINT_LENIENCY', 'return ' + callback)(beatmap, 5);
  expect(getVolume(100.75)).toBe(35);
  expect(getVolume(101)).toBe(90);
});

it('picks the nearest node before expanding selection and breaks ties in favor of selection', () => {
  const a = { id: 'a', time: 100, volume: 0, inheritedVolume: 80, selected: true };
  const b = { ...a, id: 'b', time: 200 };
  const c = { ...a, id: 'c', time: 108, selected: false };
  expect(pickVolumeLaneTargetIds([a, b, c], 107, 10)).toEqual(['c']);
  for (const items of [[a, b, c], [c, a, b]]) {
    expect(pickVolumeLaneTargetIds(items, 104, 10)).toEqual(['a', 'b']);
  }
  expect(pickVolumeLaneTargetIds([a, c], 104, 10)).toEqual(['a']);
});

it('marks only the winning green line in the fractional playback window', () => {
  const objects = [100, 200, 300, 400, 500.75, 600.75, 700].map(time => ({
    object: { id: String(time), kind: 'circle' as const, time, hitSample: { volume: 0 } },
    spanDuration: 0, endTime: time,
  }));
  const green = (time: number) => ({ time, uninherited: false });
  const red = (time: number) => ({ time, uninherited: true });
  const rows = [green(100), red(104), green(205), green(300), red(300), red(400), green(400),
    green(505.75), green(606), green(698.9)];
  const cache = createVolumeLaneCache(() => ({ objects, selected: new Set(), rows }));
  expect(cache.getObjects().map(n => n.hasGreenLine)).toEqual([false, true, true, true, true, false, false]);
});

it('passes unrounded slider times to the green line predicate', () => {
  const object = { kind: 'slider' as const, id: 's', time: 100, hitSample: { volume: 0 } };
  const nodes = buildVolumeLaneNodes([{ object, endTime: 200.4, spanDuration: 100.4 }],
    new Set(), time => time === 200.4);
  expect(nodes.map(n => n.hasGreenLine)).toEqual([false, true]);
});
