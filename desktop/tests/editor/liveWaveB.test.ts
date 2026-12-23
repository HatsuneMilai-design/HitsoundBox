import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorHistory } from '@/editor/history/history';
import {
  AddObjectCommand, MoveGreenTimingCommand, MoveObjectsCommand, RemoveObjectsCommand, RemoveTimingPointCommand, SetBookmarksCommand, SetHitSoundCommand,
  SetSampleFileCommand, SetSliderEdgeSoundCommand, SetSliderSpanCountCommand, UpdateTimingPointCommand,
} from '@/editor/history/commands';
import { applyRemoteOpToBeatmap, buildLiveOpFromEvents } from '@/editor/live/beatmapSync';
import { applyLiveOpToData, isValidLiveOp, LIVE_PROTOCOL_VERSION, liveOpConflictKeys, liveOpsConflict, type LiveAtomicOp } from '@/editor/live/protocol';
import { serializeOsu } from '@/editor/export/osuWriter';
import { parseOsu } from '@/editor/import/osuParser';

const green = (time: number): TimingPointRow => ({
  time, beatLength: -100, meter: 4, sampleIndex: 0, sampleSet: 'normal', volume: 50, uninherited: false, effects: 0,
});
const circle = (id: string, time = 10) => createCircle({ id, time, x: 1, y: 2 });
const setup = () => {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  const h = new EditorHistory(bm);
  const a = circle('a');
  bm.addObject(a);
  return { bm, h, a };
};
const sound = { whistle: false, clap: true, finish: false };

it('accepts only v2 patches with distinct identities and validated fields', () => {
  expect(LIVE_PROTOCOL_VERSION).toBe(2);
  const row = { ...green(5), id: 't' };
  const patch = (p: object): LiveAtomicOp => ({ kind: 'patch-objects', patches: [{ id: 'a', ...p }] });
  expect(isValidLiveOp(patch({ hitSound: sound }))).toBe(true);
  expect(liveOpsConflict(patch({ hitSound: sound }), patch({ time: 1 }))).toBe(false);
  expect(liveOpsConflict(patch({ x: 1 }), patch({ y: 2 }))).toBe(true);
  expect(liveOpsConflict(patch({ time: 1 }), { kind: 'remove-objects', ids: ['a'] })).toBe(true);
  for (const op of [
    { kind: 'update-objects', objects: [circle('a')] }, { kind: 'replace-timing-points', timingPoints: [row] },
    { kind: 'set-bookmarks', bookmarks: [] }, patch({}), patch({ bad: true }), patch({ x: Infinity }),
    patch({ edgeSoundPatches: [{ index: -1, flags: sound }] }), patch({ replace: circle('b') }),
    { kind: 'patch-bookmarks', add: [NaN] }, { kind: 'patch-timing-points', patch: { add: [row, row] } },
    { kind: 'patch-timing-points', patch: { update: [{ id: 'bad', after: row }] } },
    { kind: 'set-sample-file', key: 'k', source: null, unmounted: 1 },
  ]) expect(isValidLiveOp(op), JSON.stringify(op)).toBe(false);
});

it('restores only owned deletions into sorted slots, refusing duplicate IDs', () => {
  const { bm, h, a } = setup();
  expect(bm.addObject(circle('a'))).toBe(false);
  expect(bm.restoreObject(circle('a'), 0)).toBe(false);
  h.execute(new RemoveObjectsCommand([a, circle('gone')]));
  bm.addObject(circle('early', 1));
  h.undo();
  expect(bm.objects.map(o => o.id)).toEqual(['early', 'a']);
});

it('undo skips changed items, preserves independent fields, and redo never reclaims skipped items', () => {
  const { bm, h, a } = setup();
  bm.addObject(circle('b'));
  h.execute(new MoveObjectsCommand(['a','b'].map(id => ({ id, from: { x: 1, y: 2 }, to: { x: 4, y: 5 } }))));
  applyRemoteOpToBeatmap(bm, { kind: 'patch-objects', patches: [{ id: 'a', hitSound: sound }, { id: 'b', x: 9 }] });
  expect(h.undo()).toMatchObject({ applied: true, skippedConflicts: 1 });
  expect(a).toMatchObject({ hitSound: sound, x: 1 });
  bm.setObjectPosition('b', 1, 2);
  h.redo();
  expect(bm.getObject('b')?.x).toBe(1);
});

it('consumes fully conflicted commands without dirtying or advancing revision', () => {
  const { bm, h, a } = setup();
  h.execute(new SetHitSoundCommand('a', a.hitSound, sound));
  bm.setHitSound('a', { ...sound, finish: true });
  h.markSaved();
  const rev = h.revision;
  expect(h.undo()).toMatchObject({ applied: false, skippedConflicts: 1 });
  expect([h.revision, h.dirty, h.canUndo, h.canRedo]).toEqual([rev, false, false, false]);
});

it('preserves unrelated history across reconcile, closes a drag when locked, and inverts only owned bookmarks', () => {
  const { bm, h, a } = setup();
  h.begin();
  h.execute(new SetBookmarksCommand([], [5]));
  h.setReadOnly(true, 'live');
  h.setReadOnly(false, 'live');
  h.execute(new SetHitSoundCommand('a', a.hitSound, sound));
  h.invalidateConflictingCommands(new Set(['object:a:hitSound']));
  bm.setBookmarks([5, 7]);
  h.undo();
  expect(bm.data.editor.bookmarks).toEqual([7]);
  expect(a.hitSound).toEqual(sound);
});

it('assigns unique row ids on import and never writes them to osu', () => {
  const data = createEmptyBeatmapData();
  data.timingPoints = [green(100), green(200)];
  const parsed = parseOsu(serializeOsu(data)).data;
  const ids = parsed.timingPoints.map(row => row.id!);
  expect(new Set(ids).size).toBe(2);
  for (const id of ids) {
    expect(id).toBeTruthy();
    expect(serializeOsu(parsed)).not.toContain(id);
  }
});

it.each(['remove', 'move'])('restores equal-time order after undo of %s on the wire and in both reducers', action => {
  const { bm, h } = setup();
  bm.replaceTimingPoints([{ ...green(20), id: 'red', uninherited: true, beatLength: 500 },
    { ...green(20), id: 'first' }, { ...green(20), id: 'winner', volume: 80 }]);
  const viewer = new EditorBeatmap(structuredClone(bm.data));
  const data = structuredClone(bm.data);
  const sent: LiveAtomicOp[] = [];
  bm.subscribeChanges(events => {
    const { op } = buildLiveOpFromEvents(events, bm, {});
    if (!op) return;
    sent.push(op);
    expect(isValidLiveOp(op)).toBe(true);
    applyLiveOpToData(data, { audio: null, background: null, embeddedSamples: {} }, op);
    applyRemoteOpToBeatmap(viewer, op);
  });
  const row = bm.getTimingPointById('first')!;
  h.execute(action === 'remove' ? new RemoveTimingPointCommand(row) : new UpdateTimingPointCommand(row, { ...row, time: 40 }));
  expect(h.undo().applied).toBe(true);
  expect(bm.data.timingPoints.map(r => r.id)).toEqual(['red', 'first', 'winner']);
  expect(sent.at(-1)).toMatchObject({ kind: 'patch-timing-points',
    patch: { [action === 'remove' ? 'add' : 'update']: [{ id: 'first', slot: 0 }] } });
  expect(data.timingPoints).toEqual(bm.data.timingPoints);
  expect(viewer.data.timingPoints).toEqual(bm.data.timingPoints);
});

it('merges mixed slot changes in final group order, without persisting wire fields', () => {
  const { bm } = setup();
  bm.replaceTimingPoints([{ ...green(10), id: 'm' }, { ...green(20), id: 'a' }, { ...green(20), id: 'b' }]);
  const data = structuredClone(bm.data);
  const op = { kind: 'patch-timing-points', patch: {
    add: [{ ...green(20), id: 'd', slot: 3 }, { ...green(20), id: 'c', slot: 0 }],
    update: [{ id: 'm', after: { ...green(20), id: 'm' }, slot: 2 }],
  } } as const;
  expect(isValidLiveOp(op)).toBe(true);
  if (!isValidLiveOp(op)) return;
  applyLiveOpToData(data, { audio: null, background: null, embeddedSamples: {} }, op);
  applyRemoteOpToBeatmap(bm, op);
  expect(data.timingPoints.map(row => row.id)).toEqual(['c', 'a', 'm', 'd', 'b']);
  expect(data.timingPoints.every(row => !('slot' in row))).toBe(true);
  expect(bm.data.timingPoints).toEqual(data.timingPoints);
});

it('rejects malformed slots and separates field changes from explicit slot restorations', () => {
  const after = { ...green(20), id: 'y' };
  for (const slot of [-1, 0.5, 10_000, '0', null, Infinity]) {
    expect(isValidLiveOp({ kind: 'patch-timing-points', patch: { add: [{ ...after, slot }] } })).toBe(false);
    expect(isValidLiveOp({ kind: 'patch-timing-points', patch: { update: [{ id: 'y', after, slot }] } })).toBe(false);
  }
  const edit: LiveAtomicOp = { kind: 'patch-timing-points', patch: { update: [{ id: 'y', after }] } };
  const add = (uninherited: boolean): LiveAtomicOp =>
    ({ kind: 'patch-timing-points', patch: { add: [{ ...green(20), id: 'x', uninherited }] } });
  expect(liveOpsConflict(add(false), edit)).toBe(false);
  expect(liveOpsConflict(add(false), { kind: 'patch-timing-points', patch: { update: [{ id: 'y', after, slot: 0 }] } })).toBe(true);
  expect(liveOpsConflict(add(true), edit)).toBe(false);
});

it('undo follows a timing id across remote row replacement in a volume transaction', () => {
  const { bm, h } = setup();
  const row = green(20);
  bm.addTimingPoint(row);
  const id = row.id!;
  const sent: LiveAtomicOp[] = [];
  bm.subscribeChanges(events => {
    const { op } = buildLiveOpFromEvents(events, bm, {});
    if (op) sent.push(op);
  });
  h.begin();
  const mid = { ...row, volume: 60 };
  h.execute(new UpdateTimingPointCommand(row, mid));
  expect(sent[0]).toEqual({ kind: 'patch-timing-points', patch: { update: [{ id, after: mid }] } });
  applyRemoteOpToBeatmap(bm, { kind: 'patch-timing-points', patch: { update: [{ id, after: { ...mid, effects: 1 } }] } });
  h.execute(new UpdateTimingPointCommand(mid, { ...mid, volume: 70 }));
  h.end();
  h.undo();
  expect(bm.data.timingPoints[0]).toMatchObject({ id, volume: 50, effects: 1 });
});

it('does not remap a missing green or overwrite a removed slider node', () => {
  const { bm, h } = setup();
  const row = green(20);
  bm.addTimingPoint(row);
  const remap = vi.fn();
  h.execute(new MoveGreenTimingCommand([{ before: row, after: { ...row, time: 30 } }], new Map([['a','b']]), new Map([['b','a']]), remap));
  bm.removeTimingPointById(row.id!);
  expect(h.undo().applied).toBe(false);
  expect(remap).toHaveBeenCalledTimes(1);
  const slider = createSlider({ id: 's', x: 1, y: 2, time: 1, spanCount: 2 });
  bm.addObject(slider);
  h.execute(new SetSliderEdgeSoundCommand('s', 2, slider.edgeSounds[2], sound));
  bm.setSliderSpanCount('s', 1);
  expect(h.undo().skippedConflicts).toBe(1);
});

it('propagates explicit unmount clearing through both reducers', () => {
  const { bm, h } = setup();
  const peer = new EditorBeatmap(structuredClone(bm.data));
  const data = structuredClone(bm.data);
  let prev = {};
  bm.subscribeChanges(events => {
    const { op, nextSampleFiles } = buildLiveOpFromEvents(events, bm, prev);
    prev = nextSampleFiles;
    if (!op) return;
    applyRemoteOpToBeatmap(peer, op);
    applyLiveOpToData(data, { audio: null, background: null, embeddedSamples: {} }, op);
  });
  h.execute(new SetSampleFileCommand('soft-hitclap2', null, { kind: 'embedded', filename: 'test.wav' }));
  h.undo();
  expect(data.unmountedSampleKeys).toBeUndefined();
  expect(peer.data.unmountedSampleKeys).toBeUndefined();
});

it('keeps the same tie order and sends only the changed node and time fields', () => {
  const { bm } = setup();
  const slider = createSlider({ id: 's', time: 20, x: 3, y: 4, spanCount: 2 });
  bm.addObject(slider);
  const peer = new EditorBeatmap(structuredClone(bm.data));
  const data = structuredClone(bm.data);
  const sent: LiveAtomicOp[] = [];
  bm.subscribeChanges(events => {
    const { op } = buildLiveOpFromEvents(events, bm, {});
    if (!op) return;
    expect(isValidLiveOp(op)).toBe(true);
    sent.push(op);
    applyRemoteOpToBeatmap(peer, op);
    applyLiveOpToData(data, { audio: null, background: null, embeddedSamples: {} }, op);
  });
  bm.beginBatch();
  bm.setSliderEdgeSound('s', 1, sound);
  bm.setObjectTime('s', 10);
  bm.endBatch();
  expect(sent).toEqual([{ kind: 'patch-objects', patches: [
    { id: 's', time: 10, sortOrder: slider.sortOrder, edgeSoundPatches: [{ index: 1, flags: sound }] },
  ] }]);
  bm.setSliderSpanCount('s', 1);
  expect(peer.objects).toEqual(bm.objects);
  expect(data.hitObjects).toEqual(bm.objects);
});

it('consumes a conflicted redo and leaves unrelated actions in the same transaction reversible', () => {
  const { bm, h, a } = setup();
  h.begin();
  h.execute(new SetHitSoundCommand(a.id, a.hitSound, sound));
  h.execute(new SetBookmarksCommand([], [1]));
  h.end();
  h.invalidateConflictingCommands(new Set(['bookmark:1']));
  expect(h.undo().applied).toBe(true);
  expect(bm.data.editor.bookmarks).toEqual([1]);
  bm.setHitSound(a.id, { ...sound, finish: true });
  h.markSaved();
  const rev = h.revision;
  expect(h.redo()).toMatchObject({ applied: false, skippedConflicts: 1 });
  expect([h.dirty, h.revision, h.canRedo, h.canUndo]).toEqual([false, rev, false, false]);
});

it('preserves a changed edge when undoing a slider resize', () => {
  const { bm, h } = setup();
  const s = createSlider({ id: 's', time: 10, x: 0, y: 0, spanCount: 2 });
  s.edgeSounds[2] = { ...sound };
  bm.addObject(s);
  h.execute(new SetSliderSpanCountCommand('s', 2, 1));
  bm.setSliderEdgeSound('s', 0, sound);
  expect(h.undo().applied).toBe(true);
  expect(s.edgeSounds[0]).toEqual(sound);
  expect(s.edgeSounds[2]).toEqual(sound);
});

it('assigns unique ids to duplicated timing rows and rebinds cloned before values', () => {
  const { bm } = setup();
  const row = { ...green(10), id: 'existing' };
  bm.replaceTimingPoints([row, row, Object.freeze(green(20))]);
  const ids = bm.controlPoints.rows.map(r => r.id);
  expect(ids[0]).toBe('existing');
  expect(new Set(ids).size).toBe(3);
  expect(ids.every(Boolean)).toBe(true);
  expect(bm.updateTimingPoint({ ...row }, { ...row, volume: 65 })).toBe(true);
  expect(bm.getTimingPointById('existing')?.volume).toBe(65);
});

it('does not move a volume edit after a concurrent peer deletion or claim a timing slot', () => {
  const { bm, h } = setup();
  const rows = [20, 40, 90].map((volume, i) => ({ ...green(50), id: 'abc'[i], volume }));
  bm.replaceTimingPoints(rows);
  const viewer = new EditorBeatmap(structuredClone(bm.data));
  const server = structuredClone(bm.data);
  const assets = { audio: null, background: null, embeddedSamples: {} };
  const removal: LiveAtomicOp = { kind: 'patch-timing-points', patch: { remove: ['a'] } };
  applyRemoteOpToBeatmap(viewer, removal);
  applyLiveOpToData(server, assets, removal);
  const sent: LiveAtomicOp[] = [];
  bm.subscribeChanges(events => {
    const { op } = buildLiveOpFromEvents(events, bm, {});
    if (op) sent.push(op);
  });
  const cmd = new UpdateTimingPointCommand(rows[1], { ...rows[1], volume: 72 });
  h.execute(cmd);
  h.undo();
  h.redo();
  expect(sent).toHaveLength(3);
  for (const op of sent) {
    expect(op).toMatchObject({ kind: 'patch-timing-points' });
    if (op.kind !== 'patch-timing-points') throw Error('expected timing patch');
    expect(op.patch.update![0]).not.toHaveProperty('slot');
    expect(liveOpConflictKeys(op, undefined, new Map(rows.map(r => [r.id, r])))).toEqual(new Set(cmd.conflictKeys));
    applyRemoteOpToBeatmap(viewer, op);
    applyLiveOpToData(server, assets, op);
  }
  expect(viewer.data.timingPoints.map(r => [r.id, r.volume])).toEqual([['b', 72], ['c', 90]]);
  expect(server.timingPoints).toEqual(viewer.data.timingPoints);
});

it('preserves explicit same-group order restoration without anchoring ordinary batched edits', () => {
  const { bm } = setup();
  const a = { ...green(50), id: 'a' }, b = { ...green(50), id: 'b' };
  bm.replaceTimingPoints([a, b]);
  const sent: LiveAtomicOp[] = [];
  bm.subscribeChanges(events => {
    const { op } = buildLiveOpFromEvents(events, bm, {});
    if (op) sent.push(op);
  });
  bm.beginBatch();
  bm.restoreTimingPointAtSlotById('b', { ...b }, 0);
  bm.updateTimingPointById('a', { ...a, volume: 60 });
  bm.endBatch();
  expect(sent).toEqual([{ kind: 'patch-timing-points', patch: { update: [
    { id: 'b', after: b, slot: 0 }, { id: 'a', after: { ...a, volume: 60 } },
  ] } }]);
});

it('keeps the original slider edge strings after a live span undo and an unrelated reconciliation', () => {
  const bm = new EditorBeatmap(createEmptyBeatmapData()), h = new EditorHistory(bm);
  const viewer = new EditorBeatmap(createEmptyBeatmapData()), server = createEmptyBeatmapData();
  const raw = { hitSample: '0:0:0:0:', edgeSounds: '0|0', edgeSets: '0:0|0:0' };
  const slider = createSlider({ id: 'slider', x: 24, y: 36, time: 500, pixelLength: 120 });
  slider.raw = { ...raw };
  bm.subscribeChanges(events => {
    const { op } = buildLiveOpFromEvents(events, bm, {});
    if (!op) return;
    expect(isValidLiveOp(op)).toBe(true);
    applyRemoteOpToBeatmap(viewer, op);
    applyLiveOpToData(server, { audio: null, background: null, embeddedSamples: {} }, op);
  });
  h.execute(new AddObjectCommand(slider));
  h.execute(new SetSliderSpanCountCommand(slider.id, 1, 3));
  expect(server.hitObjects[0].raw).toEqual({ hitSample: raw.hitSample });
  expect(h.undo().applied).toBe(true);
  expect(viewer.getObject(slider.id)?.raw).toEqual(raw);
  expect(server.hitObjects[0].raw).toEqual(raw);
  server.editor.bookmarks = [600];
  bm.replaceData(structuredClone(server));
  expect(h.undo()).toMatchObject({ applied: true, skippedConflicts: 0 });
});

it('validates each explicitly restored slider string against the final patched nodes', () => {
  const slider = createSlider({ id: 's', x: 24, y: 36, time: 500, pixelLength: 120, spanCount: 3 });
  slider.sortOrder = 0;
  const server = { ...createEmptyBeatmapData(), hitObjects: [slider] };
  const viewer = new EditorBeatmap(structuredClone(server));
  const op: LiveAtomicOp = { kind: 'patch-objects', patches: [{
    id: 's', spanCount: 1, raw: JSON.stringify({ hitSample: '0:0:0:0:', edgeSounds: '2|0', edgeSets: '2:3|0:0' }),
    edgeSoundPatches: [{ index: 0, flags: { whistle: true, finish: false, clap: false } }],
  }] };
  expect(isValidLiveOp(op)).toBe(true);
  applyRemoteOpToBeatmap(viewer, op);
  applyLiveOpToData(server, { audio: null, background: null, embeddedSamples: {} }, op);
  expect(server.hitObjects[0].raw).toEqual({ hitSample: '0:0:0:0:', edgeSounds: '2|0' });
  expect(viewer.getObject('s')).toEqual(server.hitObjects[0]);
});
