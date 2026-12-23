import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { SetGeneralSettingsCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { applyRemoteOpToBeatmap, buildLiveOpFromEvents } from '@/editor/live/beatmapSync';
import { parseLiveStoredDifficulty } from '@/editor/live/liveDifficulty';
import { LiveSession } from '@/editor/live/liveSession';
import {
  applyLiveOpToData, isValidLiveOp, isValidLiveTimingPoint, isValidSnapshotBeatmap,
  type LiveAtomicOp, type LiveMapSnapshot,
} from '@/editor/live/protocol';

const green = {
  id: 'green', time: 0, beatLength: NaN, uninherited: false, meter: 4,
  sampleSet: 'normal', sampleIndex: 0, volume: 75, effects: 0,
} satisfies TimingPointRow;
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const assets = () => ({ audio: null, background: null, embeddedSamples: {} });

it('accepts inherited NaN in memory and null over JSON, including sibling difficulties', () => {
  const beatmap = { ...createEmptyBeatmapData(), timingPoints: [green] };
  expect(isValidSnapshotBeatmap(beatmap)).toBe(true);
  expect(isValidSnapshotBeatmap(wire(beatmap))).toBe(true);
  expect(isValidLiveTimingPoint(green)).toBe(true);
  expect(isValidLiveTimingPoint(wire(green))).toBe(true);
  const sibling = parseLiveStoredDifficulty(JSON.stringify({ kind: 'beatmap', beatmap }));
  expect(sibling.kind === 'beatmap' && sibling.beatmap.timingPoints[0].beatLength).toBeNaN();
});

it('rejects red NaN/null, infinities, non-numbers and missing line flags', () => {
  const red = { ...green, uninherited: true };
  for (const row of [red, wire(red), { ...green, beatLength: Infinity }, { ...green, beatLength: 'NaN' },
    { ...red, beatLength: -Infinity }, { ...green, beatLength: 500, uninherited: undefined }]) {
    expect(isValidSnapshotBeatmap({ ...createEmptyBeatmapData(), timingPoints: [row] })).toBe(false);
    expect(isValidLiveOp({ kind: 'patch-timing-points', patch: { add: [row] } })).toBe(false);
  }
  expect(() => parseLiveStoredDifficulty(JSON.stringify({
    kind: 'beatmap', beatmap: { ...createEmptyBeatmapData(), timingPoints: [red] },
  }))).toThrow();
});

it.each([false, true])('restores green add and update without mutating wire rows (slots=%s)', slots => {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ ...green, beatLength: -100 }];
  const receiver = new EditorBeatmap(structuredClone(data));
  const slot = slots ? { slot: 0 } : {};
  const op: LiveAtomicOp = { kind: 'patch-timing-points', patch: {
    add: [{ ...green, id: 'added', time: 10, ...slot }],
    update: [{ id: green.id, after: green, ...slot }],
  } };
  expect(isValidLiveOp(op)).toBe(true);
  const packet = wire(op);
  expect(isValidLiveOp(packet)).toBe(true);
  applyLiveOpToData(data, assets(), packet);
  applyRemoteOpToBeatmap(receiver, packet);
  for (const model of [data, receiver.data]) {
    expect(model.timingPoints.map(r => r.id)).toEqual(['green', 'added']);
    for (const row of model.timingPoints) expect(row.beatLength).toBeNaN();
  }
  expect(packet).toStrictEqual(wire(op));
});

it.each(['snapshot', 'recovery'])('rejects red NaN serialized as null during %s hydration', source => {
  const onRemoteMapSnapshot = vi.fn(), onReconciledBeatmap = vi.fn(), onToast = vi.fn();
  const session = new LiveSession({
    onRemoteMapSnapshot, onReconciledBeatmap, onToast, onReadOnlyChange: vi.fn(), onRemoteOp: vi.fn(),
    onRemoteAudio: vi.fn(), onRemoteBackground: vi.fn(), onRemoteEmbeddedSample: vi.fn(),
    onFollowPlaybackSync: vi.fn(() => true),
  });
  session['emitUi']({ code: 'room' });
  const snapshot: LiveMapSnapshot = { mapId: 'map', rev: 1, formatVersion: 14, sampleMap: {}, assets: assets(),
    beatmap: { ...createEmptyBeatmapData(), timingPoints: [green] } };
  session['handleServerMessage']({ type: 'map-snapshot', snapshot: wire(snapshot) });
  const confirmed = session['hostMapSnapshot'];
  const bad = wire({ ...snapshot, rev: 2, beatmap: { ...snapshot.beatmap, timingPoints: [{ ...green, uninherited: true }] } });
  expect(bad.beatmap.timingPoints[0].beatLength).toBeNull();
  if (source === 'snapshot') {
    session['handleServerMessage']({ type: 'map-snapshot', snapshot: bad });
  } else {
    session['pendingLocalOps'].set('edit', { mapId: 'map', op: { kind: 'patch-bookmarks', add: [1] } });
    session['handleServerMessage']({ type: 'error', message: 'reject', opId: 'edit', authoritativeMap: bad });
  }
  expect(session['hostMapSnapshot']).toBe(confirmed);
  expect(onRemoteMapSnapshot).toHaveBeenCalledOnce();
  for (const [map] of onReconciledBeatmap.mock.calls) expect(map.timingPoints[0].beatLength).toBeNaN();
  expect(onToast).toHaveBeenCalledWith('warning', expect.any(String));
});

it('hydrates map snapshots and rejected-op recovery with NaN', () => {
  const onRemoteMapSnapshot = vi.fn(), onReconciledBeatmap = vi.fn();
  const session = new LiveSession({
    onRemoteMapSnapshot, onReconciledBeatmap, onReadOnlyChange: vi.fn(), onRemoteOp: vi.fn(),
    onRemoteAudio: vi.fn(), onRemoteBackground: vi.fn(), onRemoteEmbeddedSample: vi.fn(),
    onFollowPlaybackSync: vi.fn(() => true),
  });
  session['emitUi']({ code: 'room' });
  const snapshot: LiveMapSnapshot = { mapId: 'map', rev: 1, formatVersion: 14, sampleMap: {}, assets: assets(),
    beatmap: { ...createEmptyBeatmapData(), timingPoints: [green] } };
  session['handleServerMessage']({ type: 'map-snapshot', snapshot: wire(snapshot) });
  expect.soft(onRemoteMapSnapshot.mock.calls[0][0].beatmap.timingPoints[0].beatLength).toBeNaN();
  session['pendingLocalOps'].set('edit', { mapId: 'map', op: { kind: 'patch-bookmarks', add: [1] } });
  session['handleServerMessage']({ type: 'error', message: 'reject', opId: 'edit', authoritativeMap: wire(snapshot) });
  expect(onReconciledBeatmap.mock.calls[0][0].timingPoints[0].beatLength).toBeNaN();
});

it('removes omitted General settings on command undo across sender, room and viewer', () => {
  const sender = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(sender);
  const room = structuredClone(sender.data);
  const viewer = new EditorBeatmap(structuredClone(room));
  sender.subscribeChanges(events => {
    const { op } = buildLiveOpFromEvents(events, sender, {});
    if (!op) throw new Error('Missing General op');
    const packet = wire(op);
    expect(isValidLiveOp(packet)).toBe(true);
    applyLiveOpToData(room, assets(), packet);
    applyRemoteOpToBeatmap(viewer, packet);
  });
  const models = [sender.data, room, viewer.data];
  const before = structuredClone(sender.data.general);
  const after = { ...before, countdown: 3, epilepsyWarning: true };
  history.execute(new SetGeneralSettingsCommand(before, after));
  for (const model of models) expect(model.general).toStrictEqual(after);
  history.undo();
  for (const model of models) {
    expect.soft(model.general).toStrictEqual(before);
    expect.soft(model.general.countdown).toBeUndefined();
    expect.soft('countdown' in model.general).toBe(false);
    expect.soft('epilepsyWarning' in model.general).toBe(false);
  }
});
