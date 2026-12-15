import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import { draftFromBeatmap } from '@/editor/beatmap/songSetup';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { serializeOsu } from '@/editor/export/osuWriter';
import { applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';

const row = (beatLength: number) => ({
  time: 10, beatLength, meter: 4, volume: 80, sampleSet: 'normal' as const,
  sampleIndex: 0, effects: 0, uninherited: beatLength > 0,
});

it('orders reds before greens, preserving equal-kind order on import, replacement, insert and write', () => {
  const data = createEmptyBeatmapData();
  data.timingPoints = [-50, 400, -100, 300].map(row);
  const expected = [400, 300, -50, -100];
  const points = new ControlPoints(data.timingPoints);
  expect.soft(points.rows.map(r => r.beatLength)).toEqual(expected);
  points.replaceAll(data.timingPoints);
  points.add(row(200));
  expect.soft(points.rows.map(r => r.beatLength)).toEqual([400, 300, 200, -50, -100]);
  const lines = serializeOsu(data).split('\n').filter(line => line.startsWith('10,'));
  expect(lines.map(line => Number(line.split(',')[1]))).toEqual(expected);
});

it('drops missing raw and invalidates stale node strings on remote span changes', () => {
  const map = new EditorBeatmap(createEmptyBeatmapData());
  const circle = createCircle({ id: 'c', x: 10, y: 20, time: 10 });
  const slider = createSlider({ id: 's', x: 10, y: 20, time: 20, spanCount: 2 });
  map.addObject({ ...circle, raw: { hitSample: 'stale' } });
  map.addObject(slider);
  const raw = { hitSample: '0:0:0:0:', edgeSounds: '0|0|0', edgeSets: '0:0|0:0|0:0' };
  applyRemoteOpToBeatmap(map, { kind: 'update-objects', objects: [
    circle, { ...createSlider({ ...slider, spanCount: 1, edgeSounds: undefined, edgeSets: undefined }), raw },
  ] });
  expect.soft(map.getObject('c')).not.toHaveProperty('raw');
  expect(map.getObject('s')?.raw).toEqual({ hitSample: raw.hitSample });
});

it('snapshots wait for pending embedded writes of the same project only', async () => {
  const backend = createMemoryBackend();
  const store = new ProjectAssetStore(backend);
  const put = backend.putAsset.bind(backend);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(backend, 'putAsset').mockImplementation(async (...args) => { await gate; await put(...args); });
  const saving = store.saveEmbeddedSample('p', 'kick.wav', new Blob(['kick']));
  const snapshot = store.snapshotAllFor('p');
  await store.snapshotAllFor('p2');
  release();
  await saving;
  expect((await snapshot).embeddedSamples.map(item => item.filename)).toEqual(['kick.wav']);
});

function difficultyOps() {
  const backend = createMemoryBackend();
  const data = createEmptyBeatmapData();
  data.metadata.version = 'Main';
  data.timingPoints.push(row(500));
  const getUser = vi.fn(() => null);
  const setDifficultySet = vi.fn();
  const deps = {
    beatmap: new EditorBeatmap(data), history: { revision: 1, markSaved: vi.fn(), markUnsaved: vi.fn() },
    assetStore: new ProjectAssetStore(backend), projectStore: new EditorProjectStore(backend),
    difficultySetRef: { current: { currentId: 'a', entries: [
      { id: 'a', version: 'Main', mode: 0, objectCount: 0, filename: 'a.osu' },
      { id: 'b', version: 'Other', mode: 0, objectCount: 0, filename: 'b.osu' },
    ] } },
    projectIdRef: { current: 'p' }, createdAtRef: { current: 1 }, sampleMapRef: { current: {} },
    embeddedNamesRef: { current: [] }, extraFilesRef: { current: [] }, derived: { formatVersion: 14 },
    player: { clock: { pause: vi.fn() } }, setLastSavedAt: vi.fn(), setCurrentProjectId: vi.fn(),
    getUser, setDifficultySet, setDirty: vi.fn(), setNotice: vi.fn(),
  } as unknown as ProjectOpsDeps;
  const capture = vi.fn<(ops: ReturnType<typeof useProjectOps>) => void>();
  function Harness() { capture(useProjectOps(deps)); return null; }
  renderToString(createElement(Harness));
  const ops = capture.mock.calls[0][0];
  const draft = { ...draftFromBeatmap(data, 'edit'), title: 'Changed' };
  return { ops, getUser, draft, deps };
}

it('blocks difficulty mutations while a local save is in flight', async () => {
  const { ops, draft, deps } = difficultyOps();
  const saving = ops.saveNowRef.current();
  const busy = { ok: false, error: '上一次保存还未完成，请稍候重试' };
  const attempts = [
    ops.doCreateDifficulty({ ...draft, version: 'New' }, 'empty'),
    ops.doApplySongSetup(draft),
    ops.doDeleteDifficulty('b'),
  ];
  expect.soft(await Promise.all(attempts)).toEqual([busy, busy, busy]);
  expect(await saving).toBe(true);
  expect(deps.history.markUnsaved).not.toHaveBeenCalled();
});

it.each(['switch', 'setup', 'delete'])('blocks local and cloud saves throughout a difficulty %s', async action => {
  const { ops, getUser, draft, deps } = difficultyOps();
  getUser.mockClear(); // Ignore the cloud list initialization during render.
  const mutation = action === 'switch' ? ops.doSwitchDifficulty('b')
    : action === 'setup' ? ops.doApplySongSetup(draft) : ops.doDeleteDifficulty('b');
  const cloud = ops.saveCloudNowRef.current();
  const local = ops.saveNowRef.current();
  expect.soft(await local).toBe(false);
  expect(await cloud).toBe(false);
  await mutation;
  expect(getUser).not.toHaveBeenCalled();
  expect(deps.history.markSaved).not.toHaveBeenCalled();
  expect(await ops.saveNowRef.current()).toBe(true);
});

it('does not enter a difficulty switch while a cloud save owns the project', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const flush = vi.fn(async () => { await gate; return true; });
  const deps = {
    beatmap: { objects: [{}] }, history: { revision: 1 }, getUser: () => ({ id: 1 }),
    difficultySetRef: { current: { currentId: 'a' } }, projectIdRef: { current: 'p' },
    flushMidiTrack: flush, persistFallbackAssets: async () => { throw new Error('end save'); },
    player: { clock: { pause: vi.fn() } }, setCloudBusy: vi.fn(),
  } as unknown as ProjectOpsDeps;
  let ops!: ReturnType<typeof useProjectOps>;
  // eslint-disable-next-line react-hooks/globals
  function Harness() { ops = useProjectOps(deps); return null; }
  renderToString(createElement(Harness));
  const saving = ops.saveCloudNowRef.current();
  const switching = ops.doSwitchDifficulty('b');
  expect.soft(flush).toHaveBeenCalledTimes(1);
  release();
  await Promise.allSettled([saving, switching]);
  expect(deps.player.clock.pause).not.toHaveBeenCalled();
});
