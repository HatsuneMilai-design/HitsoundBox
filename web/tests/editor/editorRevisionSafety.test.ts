import { describe, expect, it, vi } from 'vitest';
import { prepareSwitchTarget } from '@/editor/beatmap/difficultySet';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { buildBeatmapFiles } from '@/editor/export/oszExport';
import {
  AddObjectCommand, SetObjectTimeCommand, SetSliderSpanCountCommand, UpdateTimingPointCommand,
} from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import {
  SetSliderSpanStateCommand, snapshotSliderSpans, TransformObjectsCommand,
} from '@/editor/playfield/geometryEditing';
import { MoveObjectTimesCommand } from '@/editor/timeline/objectTimeDrag';

function withSounds(rawFilename: string, line: string) {
  const data = createEmptyBeatmapData();
  const circle = createCircle({ x: 10, y: 20, time: 300 });
  circle.hitSample.rawFilename = rawFilename;
  data.hitObjects.push(circle);
  data.raw = { bom: false, eol: '\n', preamble: [], rawSections: [], extraLines: { Events: [{ after: 0, line }] } };
  return data;
}

it('exports explicit sounds across parsed and raw difficulties even without mounted slots', async () => {
  const beatmap = withSounds('sfx/One.wav', 'Sample,100,0,"sfx/a,b.ogg",80');
  const other = withSounds('soft-hitclap2.wav', '5,120,1,"second.wav",90');
  other.sampleFiles.stale = { kind: 'embedded', filename: 'stale.wav' };
  const text = [
    'osu file format v14', '[Events]', 'Sample,100,0,"raw.wav",100', '5,120,0,"missing.wav",50',
    '//Sample,500,0,"ignored.wav",100', '[HitObjects]',
    '32,64,300,1,0,0:0:0:0:raw-hit.wav', '64,96,500,128,0,800:0:0:0:0:hold.wav',
    '64,96,900,8,0,1200,0:0:0:0:raw-spin.ogg',
    '32,64,1400,2,0,L|40:60,1,100,0|0,0:0|0:0,0:0:0:0:raw-slide.wav',
    '32,64,1800,1,0,0:0:0:0:SFX\\one.WAV', '32,64,2000,1,0,0:0:0:0:missing-hit.wav',
  ].join('\r\n');
  const load = vi.fn(async (name: string) => name.startsWith('missing') ? null : new Uint8Array([42]));
  const { files, report } = await buildBeatmapFiles({
    beatmap, sampleMap: {}, fetchSample: vi.fn(), loadEmbeddedSample: load,
    audio: { filename: 'song.mp3', bytes: new Uint8Array([1]) },
    otherDifficulties: [{ kind: 'beatmap', beatmap: other, sampleMap: {} }, { kind: 'raw', filename: 'other.osu', text }],
  });
  expect(new TextDecoder().decode(files['other.osu'])).toBe(text);
  for (const name of ['sfx/One.wav', 'sfx/a,b.ogg', 'soft-hitclap2.wav', 'second.wav', 'raw.wav',
    'raw-hit.wav', 'hold.wav', 'raw-spin.ogg', 'raw-slide.wav']) {
    expect(files[name], name).toEqual(new Uint8Array([42]));
  }
  expect(load).toHaveBeenCalledTimes(11);
  expect(report.skipped.map(s => s.name).sort()).toEqual(['missing-hit.wav', 'missing.wav']);
});

it('does not duplicate mounted samples or read unsafe explicit paths', async () => {
  const beatmap = withSounds('SOFT-hitclap2.wav', 'Sample,100,0,"../outside.ogg",80');
  beatmap.sampleFiles['soft-hitclap2'] = { kind: 'embedded', filename: 'soft-hitclap2.wav' };
  const load = vi.fn(async () => new Uint8Array([1]));
  const { files, report } = await buildBeatmapFiles({ beatmap, sampleMap: {}, fetchSample: vi.fn(), loadEmbeddedSample: load });
  expect(load).toHaveBeenCalledTimes(1);
  expect(Object.keys(files).filter(s => s.endsWith('.wav'))).toEqual(['soft-hitclap2.wav']);
  expect(report.skipped.map(s => s.name)).toContain('../outside.ogg');
});

it('treats NaN as an unchanged inherited beat length and supports SV change, undo and redo', () => {
  const data = createEmptyBeatmapData();
  const row = { id: 'green', time: 500, beatLength: NaN, meter: 4, sampleSet: 'normal' as const,
    sampleIndex: 1, volume: 90, uninherited: false, effects: 0 };
  data.timingPoints = [row];
  const bm = new EditorBeatmap(data);
  const history = new EditorHistory(bm);
  expect(new UpdateTimingPointCommand(row, { ...row }).do(bm)).toMatchObject({ applied: false, skippedConflicts: 0 });
  history.execute(new UpdateTimingPointCommand(row, { ...row, beatLength: -50 }));
  expect(bm.getTimingPointById(row.id)?.beatLength).toBe(-50);
  history.undo();
  expect(bm.getTimingPointById(row.id)?.beatLength).toBeNaN();
  history.redo();
  expect(bm.getTimingPointById(row.id)?.beatLength).toBe(-50);
});

it('clears absent shared fields and clones explicit empty groups when switching difficulties', () => {
  const current = createEmptyBeatmapData();
  const target = { ...createEmptyBeatmapData(), sampleGroupNames: { 2: 'old' },
    pinnedSampleIndices: [2], unmountedSampleKeys: ['soft-hitclap2'] };
  const next = prepareSwitchTarget(target, current);
  expect(next.sampleGroupNames).toBeUndefined();
  expect(next.pinnedSampleIndices).toBeUndefined();
  expect(next.unmountedSampleKeys).toBeUndefined();
  current.pinnedSampleIndices = [];
  current.unmountedSampleKeys = [];
  current.sampleGroupNames = {};
  const cleared = prepareSwitchTarget(target, current);
  expect(cleared).toMatchObject({ pinnedSampleIndices: [], unmountedSampleKeys: [], sampleGroupNames: {} });
  expect(cleared.unmountedSampleKeys).not.toBe(current.unmountedSampleKeys);
  expect(target.unmountedSampleKeys).toEqual(['soft-hitclap2']);
});

it.each(['span', 'count'])('can undo paste after undoing a slider %s edit with raw node strings', kind => {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(bm);
  const slider = createSlider({ x: 24, y: 36, time: 500, pixelLength: 120 });
  slider.raw = { hitSample: '0:0:0:0:', edgeSounds: '0|0', edgeSets: '0:0|0:0' };
  history.execute(new AddObjectCommand(slider));
  const after = snapshotSliderSpans(createSlider({ x: 24, y: 36, time: 500, pixelLength: 120, spanCount: 3 }));
  history.execute(kind === 'span' ? new SetSliderSpanStateCommand(slider, after) : new SetSliderSpanCountCommand(slider.id, 1, 3));
  expect(slider.spanCount).toBe(3);
  expect(slider.raw).toEqual({ hitSample: '0:0:0:0:' });
  history.undo();
  expect(slider.spanCount).toBe(1);
  expect(slider.raw).toEqual({ hitSample: '0:0:0:0:', edgeSounds: '0|0', edgeSets: '0:0|0:0' });
  history.undo();
  expect(bm.data.hitObjects).toHaveLength(0);
  history.redo();
  history.redo();
  expect(bm.getObject(slider.id)).toMatchObject({ spanCount: 3 });
});

describe.each(['timeline', 'transform'])('atomic spinner intervals in %s commands', kind => {
  function setup(time: number, endTime: number) {
    const data = createEmptyBeatmapData();
    const spinner = createSpinner({ time: 1000, endTime: 1500 });
    const circle = createCircle({ x: 10, y: 12, time: 800 });
    data.hitObjects = [circle, spinner];
    const bm = new EditorBeatmap(data);
    const history = new EditorHistory(bm);
    const after = { ...spinner, time, endTime };
    history.execute(kind === 'timeline'
      ? new MoveObjectTimesCommand(bm, [after, { id: circle.id, time: 600 }])
      : new TransformObjectsCommand('reverse', [
        { id: spinner.id, before: spinner, after },
        { id: circle.id, before: circle, after: { ...circle, time: 600 } },
      ]));
    return { bm, history, spinner, circle };
  }

  it('preserves the whole interval if a single endpoint diverges while undoing other objects', () => {
    const { bm, history, spinner, circle } = setup(2000, 2500);
    bm.setObjectTime(spinner.id, 2100);
    history.undo();
    expect(spinner).toMatchObject({ time: 2100, endTime: 2500 });
    expect(circle.time).toBe(800);
    history.redo();
    expect(spinner).toMatchObject({ time: 2100, endTime: 2500 });
    expect(circle.time).toBe(600);
  });

  it.each(['time', 'endTime'])('drops both endpoints on a remote %s conflict even if only the other endpoint moved', field => {
    const time = field === 'time' ? 1000 : 1100;
    const endTime = field === 'endTime' ? 1500 : 1600;
    const { history, spinner, circle } = setup(time, endTime);
    history.invalidateConflictingCommands(new Set(['object:' + spinner.id + ':' + field]));
    history.undo();
    expect(spinner).toMatchObject({ time, endTime });
    expect(circle.time).toBe(800);
  });

  it('rejects invalid intervals before committing an edit', () => {
    const { spinner, circle } = setup(2000, 1900);
    expect(spinner).toMatchObject({ time: 1000, endTime: 1500 });
    expect(circle.time).toBe(600);
  });
});

it('rejects invalid spinner intervals in direct model writes', () => {
  const spinner = createSpinner({ time: 1000, endTime: 1500 });
  const bm = new EditorBeatmap({ ...createEmptyBeatmapData(), hitObjects: [spinner] });
  bm.setObjectTime(spinner.id, 2000);
  bm.setObjectTimes([{ id: spinner.id, time: 900, endTime: NaN }]);
  bm.applyTransformStates([{ id: spinner.id, state: { ...spinner, time: 2100, endTime: 1000 } }]);
  expect(spinner).toMatchObject({ time: 1000, endTime: 1500 });
});

it('does not restore stale slider node strings over independently edited nodes', () => {
  const slider = createSlider({ x: 24, y: 36, time: 500, pixelLength: 120 });
  slider.raw = { edgeSounds: '0|0', edgeSets: '0:0|0:0' };
  const bm = new EditorBeatmap({ ...createEmptyBeatmapData(), hitObjects: [slider] });
  const history = new EditorHistory(bm);
  history.execute(new SetSliderSpanCountCommand(slider.id, 1, 3));
  bm.setSliderEdgeSound(slider.id, 0, { whistle: true, clap: false, finish: false });
  history.undo();
  expect(slider.spanCount).toBe(1);
  expect(slider.edgeSounds[0].whistle).toBe(true);
  expect(slider.raw?.edgeSounds).toBeUndefined();
});

it('keeps start-only spinner commands atomic when the end changes', () => {
  const spinner = createSpinner({ time: 1000, endTime: 1500 });
  const bm = new EditorBeatmap({ ...createEmptyBeatmapData(), hitObjects: [spinner] });
  const history = new EditorHistory(bm);
  history.execute(new SetObjectTimeCommand(spinner.id, 1000, 2000));
  expect(history.canUndo).toBe(false);
  history.execute(new SetObjectTimeCommand(spinner.id, 1000, 800));
  bm.setObjectTimes([{ id: spinner.id, time: 800, endTime: 900 }]);
  history.undo();
  expect(spinner).toMatchObject({ time: 800, endTime: 900 });
});

it('includes external storyboard samples and reports missing bytes without rewriting the storyboard', async () => {
  const osb = new TextEncoder().encode('[Events]\r\nSample,0,0,"story.wav",100\r\n5,100,0,missing.ogg,80');
  const { files, report } = await buildBeatmapFiles({
    beatmap: createEmptyBeatmapData(), sampleMap: {}, fetchSample: vi.fn(),
    extraFiles: ['story.osb'], loadExtraFile: async () => osb,
    loadEmbeddedSample: async name => name === 'story.wav' ? new Uint8Array([12]) : null,
  });
  expect(files['story.osb']).toEqual(osb);
  expect(files['story.wav']).toEqual(new Uint8Array([12]));
  expect(report.skipped.map(s => s.name)).toContain('missing.ogg');
});
