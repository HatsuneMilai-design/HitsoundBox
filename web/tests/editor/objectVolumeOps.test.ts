import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { AddTimingPointCommand, RemoveTimingPointCommand, UpdateTimingPointCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { objectVolumeCommands } from '@/editor/hitsound/objectVolumeOps';

function green(time = 1000, volume = 60): TimingPointRow {
  return { time, volume, beatLength: -50, meter: 4, sampleSet: 'drum', sampleIndex: 3, uninherited: false, effects: 1 };
}
function setup(rows: TimingPointRow[], times: number[] = []) {
  const data = createEmptyBeatmapData();
  data.timingPoints = rows;
  data.hitObjects = times.map(time => {
    const obj = createCircle({ id: String(time), time, x: 0, y: 0 });
    obj.hitSample.volume = 35;
    return obj;
  });
  const bm = new EditorBeatmap(data);
  const targets = data.hitObjects.map(({ id, time }) => ({ id, time, volume: 35, selected: true }));
  return { bm, history: new EditorHistory(bm), targets };
}

describe('timing history after remote replacement', () => {
  it('rejects an obsolete reference without inserting a new row', () => {
    const { bm } = setup([green()]);
    expect(bm.updateTimingPoint(green(), green(1000, 75))).toBe(false);
    expect(bm.controlPoints.rows).toMatchObject([green()]);
  });

  it.each(['add', 'update', 'remove'])('does not replay stale %s across a replacement', kind => {
    const row = green();
    const { bm, history } = setup(kind === 'add' ? [] : [row]);
    history.execute(kind === 'add' ? new AddTimingPointCommand(row)
      : kind === 'remove' ? new RemoveTimingPointCommand(row)
      : new UpdateTimingPointCommand(row, green(1000, 85)));
    const remote = [{ ...green(1000, 45), id: 'remote' }];
    applyRemoteOpToBeatmap(bm, { kind: 'patch-timing-points', patch: { remove: [row.id!], add: remote } });
    history.undo();
    expect(bm.controlPoints.rows).toEqual(remote);
    history.redo();
    expect(bm.controlPoints.rows).toEqual(remote);
  });

  it('does not resurrect a locally removed row after a remote slot replacement', () => {
    const row = green();
    const { bm, history } = setup([row]);
    history.execute(new RemoveTimingPointCommand(row));
    const remoteRow = { ...green(1000, 45), id: 'remote' };
    applyRemoteOpToBeatmap(bm, {
      kind: 'patch-timing-points', patch: { remove: [row.id!], add: [{ ...remoteRow, slot: 0 }] },
    });
    history.undo();
    expect(bm.controlPoints.rows).toEqual([remoteRow]);
    history.redo();
    expect(bm.controlPoints.rows).toEqual([remoteRow]);
  });

  it('counts a present row removed by a remote slot replacement exactly once', () => {
    const row = green();
    const { bm } = setup([row]);
    applyRemoteOpToBeatmap(bm, {
      kind: 'patch-timing-points', patch: { remove: [row.id!], add: [{ ...green(), id: 'remote', slot: 0 }] },
    });
    expect(bm.timingRemovalVersion(row.id!)).toBe(1);
  });

  it('does not allocate removal history for an unknown remote ID', () => {
    const { bm } = setup([]);
    expect(bm.recordRemoteTimingRemoval('never-seen')).toBe(false);
    expect(bm.timingRemovalVersion('never-seen')).toBe(0);
  });

  it('does not resurrect a row removed remotely, but normal local undo still works', () => {
    const row = green();
    const { bm, history } = setup([row]);
    history.execute(new RemoveTimingPointCommand(row));
    history.undo();
    expect(bm.controlPoints.rows).toEqual([row]);
    history.redo();
    applyRemoteOpToBeatmap(bm, { kind: 'patch-timing-points', patch: { remove: [row.id!] } });
    history.undo();
    expect(bm.controlPoints.rows).toEqual([]);
  });
});

describe('object volume editing', () => {
  it.each([true, false])('undo restores only a volume cleared by the last redo (remote inheritance=%s)', remote => {
    const { bm, history, targets } = setup([green()], [1000]);
    history.executeBatch(objectVolumeCommands(bm, targets, 80));
    expect(bm.objects[0].hitSample.volume).toBe(0);
    history.undo();
    expect(bm.objects[0].hitSample.volume).toBe(35);
    if (remote) bm.setHitSample('1000', { ...bm.objects[0].hitSample, volume: 0 });
    history.redo();
    expect(bm.objects[0].hitSample.volume).toBe(0);
    history.undo();
    expect(bm.objects[0].hitSample.volume).toBe(remote ? 0 : 35);
  });

  it('preserves collaborator hit sample edits through volume undo and redo', () => {
    const { bm, history, targets } = setup([green()], [1000]);
    const ops = objectVolumeCommands(bm, targets, 80);
    expect(ops.at(-1)?.label).toBe('修改 HitSample');
    history.executeBatch(ops);
    expect(bm.objects[0].hitSample.volume).toBe(0);
    const remote = {
      ...bm.objects[0].hitSample, normalSet: 'soft', additionSet: 'drum', customIndex: 7,
      rawFilename: 'snare.wav', sampleRef: { kind: 'library', entryKey: 'kit|snare.wav' },
    } as const;
    bm.setHitSample('1000', remote);
    history.undo();
    expect.soft(bm.objects[0].hitSample).toEqual({ ...remote, volume: 35 });
    history.redo();
    expect(bm.objects[0].hitSample).toEqual(remote);
  });

  it.each(['applied', 'undone'])('keeps a collaborator override while the edit is %s', state => {
    const { bm, history, targets } = setup([green()], [1000]);
    history.executeBatch(objectVolumeCommands(bm, targets, 80));
    if (state === 'undone') history.undo();
    bm.setHitSample('1000', { ...bm.objects[0].hitSample, volume: 72 });
    if (state === 'applied') history.undo();
    expect.soft(bm.objects[0].hitSample.volume).toBe(72);
    history.redo();
    expect.soft(bm.objects[0].hitSample.volume).toBe(72);
    history.undo();
    expect(bm.objects[0].hitSample.volume).toBe(72);
  });

  it('updates a shared green line once and clears both overrides', () => {
    const { bm, history, targets } = setup([green()], [999, 1001]);
    const ops = objectVolumeCommands(bm, targets, 80);
    expect(ops.filter(op => op instanceof UpdateTimingPointCommand)).toHaveLength(1);
    history.executeBatch(ops);
    expect(bm.controlPoints.rows).toMatchObject([green(1000, 80)]);
    expect(bm.objects.map(o => o.hitSample.volume)).toEqual([0, 0]);
  });

  it.each([1003, 1005])('updates the actual +5ms winner at %i before clearing the override', time => {
    const { bm, history, targets } = setup([green(), green(time, 40)], [1000]);
    history.executeBatch(objectVolumeCommands(bm, targets, 80));
    expect(bm.controlPoints.samplePointAt(1005).volume).toBe(80);
    expect(bm.objects[0].hitSample.volume).toBe(0);
    expect(bm.controlPoints.rows).toMatchObject([green(), green(time, 80)]);
  });

  it('preserves a later red line and applies a green at its timestamp', () => {
    const red = { ...green(1003), uninherited: true, beatLength: 500 };
    const { bm, history, targets } = setup([red, green(1006)], [1000]);
    history.executeBatch(objectVolumeCommands(bm, targets, 80));
    expect(bm.controlPoints.samplePointAt(1005).volume).toBe(80);
    expect(bm.controlPoints.rows).toContain(red);
    expect(bm.controlPoints.samplePointAt(1006).volume).toBe(60);
  });

  it('keeps independent volume when the requested volume cannot be inherited', () => {
    const { bm, history, targets } = setup([green()], [1000]);
    history.executeBatch(objectVolumeCommands(bm, targets, 0));
    expect(bm.objects[0].hitSample.volume).toBe(35);
  });

  it('keeps the override if a remote replacement invalidates the planned update', () => {
    const { bm, history, targets } = setup([green()], [1000]);
    const ops = objectVolumeCommands(bm, targets, 80);
    applyRemoteOpToBeatmap(bm, { kind: 'patch-timing-points', patch: { remove: [bm.controlPoints.rows[0].id!], add: [{ ...green(1003, 50), id: 'remote' }] } });
    history.executeBatch(ops);
    expect(bm.controlPoints.rows).toMatchObject([green(1003, 50)]);
    expect(bm.objects[0].hitSample.volume).toBe(35);
  });

  it('leaves the slider body override intact when editing a node', () => {
    const { bm, history } = setup([]);
    const slider = createSlider({ id: 's', time: 1000, x: 0, y: 0 });
    slider.hitSample.volume = 35;
    bm.addObject(slider);
    history.executeBatch(objectVolumeCommands(bm, [{ id: 's#0', objectId: 's', time: 1000, volume: 0, selected: true }], 80));
    expect(bm.controlPoints.samplePointAt(1005).volume).toBe(80);
    expect(bm.objects[0].hitSample.volume).toBe(35);
  });
});
