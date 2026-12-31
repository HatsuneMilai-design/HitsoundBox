import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { TrackPlayer } from '@/editor/audio/trackPlayer';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { applyMapsetToolsProposal } from '@/editor/beatmap/mapsetToolsEngine';

const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
const liveSyncSource = readFileSync(new URL('../../../packages/shared/src/editor/useLiveSessionSync.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const canvasWheelSource = readFileSync(new URL('../../../packages/shared/src/editor/useEditorCanvasAndWheel.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
afterEach(() => { vi.useRealTimers(); });

it('suppresses clock, background and frame broadcasts while following', () => {
  expect(source).toMatch(/useEditorCanvasAndWheel\(\{[\s\S]*?\n\s+liveSession,[\s\S]*?\n\s+syncingFollowRef,/);
  const guards = (source + '\n' + canvasWheelSource).match(/if \([^\n]*liveSession\.isActive && !syncingFollowRef\.current[^\n]+/g);
  expect(guards).toHaveLength(3);
  for (const guard of guards!) expect(guard).toContain('liveSession.getSnapshot().followClientId === null');
});

it('applies RTC and WS drift thresholds, cooldown and one paused frame', () => {
  const code = liveSyncSource.split('onFollowPlaybackSync: (timeMs, isPlaying, nextRate) => ')[1].split(/,\s*onReadOnlyChange:/)[0];
  let now = 1000, rtc = false;
  const clock = { isPlaying: true, currentTime: 0, seek: vi.fn(), setRate: vi.fn() };
  const frame = vi.fn(() => 1);
  const deps = { clock, player: { playbackRate: 1 }, derived: { maxEndTime: 10000 },
    syncingFollowRef: {}, lastFollowSeekAtRef: { current: 0 }, followTimeRafRef: { current: null },
    performance: { now: () => now }, liveSession: { isFollowingOverRtc: () => rtc },
    setRateState: vi.fn(), viewport: { followTime: vi.fn() }, requestAnimationFrame: frame,
    clampSeekTime: (t: number) => t, lastShownTimeRef: {}, setTime: vi.fn(), treatInterruptedAudioContextAsBlocked: false };
  const sync = new Function(...Object.keys(deps), 'return (timeMs, isPlaying, nextRate) => ' + code)(...Object.values(deps));
  sync(400, true, 1);
  expect(clock.seek).not.toHaveBeenCalled();
  rtc = true;
  sync(400, true, 1);
  now += 599;
  sync(750, true, 1);
  expect(clock.seek).toHaveBeenCalledTimes(1);
  sync(750, true, 1.5);
  expect(clock.seek).toHaveBeenCalledTimes(2);
  clock.isPlaying = false;
  sync(100, false, 1);
  sync(200, false, 1);
  expect(frame).toHaveBeenCalledTimes(1);
});

it('releases stretch after 30s at 1x and cancels on direct clock reuse', () => {
  vi.useFakeTimers();
  const player = new TrackPlayer({ now: () => 0 });
  const dispose = vi.fn();
  Object.assign(player, { stretcher: { dispose } });
  player.clock.setRate(0.75);
  player.setRate(1);
  vi.advanceTimersByTime(29999);
  player.clock.setRate(1.5);
  expect(player['stretchIdleTimer']).toBeNull();
  vi.advanceTimersByTime(30001);
  expect(dispose).not.toHaveBeenCalled();
  player.clock.setRate(1);
  vi.advanceTimersByTime(30000);
  expect(dispose).toHaveBeenCalledOnce();
});

it.each([true, false])('restores local read-only %s after Live releases its lock', local => {
  const history = new EditorHistory(new EditorBeatmap(createEmptyBeatmapData()));
  history.setReadOnly(local);
  const body = liveSyncSource.split('onReadOnlyChange: (readOnly) => {')[1].split(/,\s*onToast:/)[0];
  const deps = { history, setLiveReadOnly: vi.fn(), liveReadOnlyRef: {}, endVolumeDragsRef: { current: vi.fn() },
    cancelPlayfieldGestureRef: {}, cancelTimelineGestureRef: {}, placement: { cancel: vi.fn() } };
  const update = new Function(...Object.keys(deps), 'return readOnly => {' + body)(...Object.values(deps));
  update(true);
  expect(history.readOnly).toBe(true);
  update(false);
  update(false);
  expect(history.readOnly).toBe(local);
});

it('restores sibling difficulties when executing the current batch throws', async () => {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(beatmap);
  vi.spyOn(history, 'executeBatch').mockImplementation(() => { throw new Error('batch failed'); });
  const before = { kind: 'raw', text: '[Metadata]\nTitle:old\n' };
  let stored: unknown = before;
  const saveDifficulty = vi.fn(async (_pid: string, _id: string, value: unknown) => { stored = value; });
  const params = { beatmap, history, projectId: 'p', selectedIds: [], editMode: 'objects', formatVersion: 14,
    sampleMap: {}, liveReadOnly: false, difficultySet: { currentId: 'one', entries: [{ id: 'one' }, { id: 'two' }] },
    assetStore: { loadDifficulty: async () => stored, saveDifficulty },
    proposal: { title: 'sync', operations: [{ op: 'sync_metadata', fields: ['title'], targetDifficulties: 'all', overrides: { title: 'new' } }] } };
  await expect(applyMapsetToolsProposal(params as unknown as Parameters<typeof applyMapsetToolsProposal>[0])).rejects.toThrow('batch failed');
  expect(saveDifficulty).toHaveBeenCalledTimes(2);
  expect(saveDifficulty).toHaveBeenLastCalledWith('p', 'two', before);
});

it('rolls back current and sibling difficulties when the second Mascot command fails', async () => {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(beatmap);
  const before = structuredClone(beatmap.data);
  const siblings = new Map(['two', 'three'].map(id => [id, { kind: 'raw', text: '[Metadata]\nTitle:' + id + '\nArtist:original\n' }]));
  const originals = structuredClone(siblings);
  const saveDifficulty = vi.fn(async (_pid: string, id: string, value: { kind: string; text: string }) => {
    siblings.set(id, structuredClone(value));
  });
  const changes = vi.fn();
  beatmap.subscribeChanges(changes);
  const setField = beatmap.setMetadataField.bind(beatmap);
  const set = vi.spyOn(beatmap, 'setMetadataField').mockImplementation((key, value) => {
    if (key === 'artist') {
      expect(beatmap.data.metadata.title).toBe('new title');
      expect(siblings.get('two')!.text).toContain('new title');
      expect(siblings.get('three')!.text).toContain('new title');
      throw new Error('second command failed');
    }
    setField(key, value);
  });
  const params = { beatmap, history, projectId: 'p', selectedIds: [], editMode: 'objects', formatVersion: 14,
    sampleMap: {}, liveReadOnly: false, difficultySet: { currentId: 'one', entries: ['one', 'two', 'three'].map(id => ({ id })) },
    assetStore: { loadDifficulty: async (_pid: string, id: string) => siblings.get(id), saveDifficulty },
    proposal: { title: 'sync', operations: [{ op: 'sync_metadata', fields: ['title', 'artist'],
      targetDifficulties: 'all', overrides: { title: 'new title', artist: 'new artist' } }] } };
  await expect(applyMapsetToolsProposal(params as unknown as Parameters<typeof applyMapsetToolsProposal>[0]))
    .rejects.toThrow('second command failed');
  expect(set.mock.calls.slice(0, 2).map(([key]) => key)).toEqual(['title', 'artist']);
  expect(siblings).toStrictEqual(originals);
  expect(saveDifficulty).toHaveBeenCalledTimes(4);
  expect.soft(beatmap.data).toStrictEqual(before);
  expect.soft(history.canUndo).toBe(false);
  expect.soft(history.dirty).toBe(false);
  expect.soft(history.revision).toBe(0);
  expect(changes).not.toHaveBeenCalled();
});

it('clears both editor read-only gates when the project unlocks after Live', () => {
  const history = new EditorHistory(new EditorBeatmap(createEmptyBeatmapData()));
  const liveReadOnlyRef = { current: false };
  let liveReadOnly = false;
  const deps = { history, liveReadOnlyRef, setLiveReadOnly: (value: boolean) => { liveReadOnly = value; },
    setDirty: vi.fn(), endVolumeDragsRef: { current: vi.fn() }, cancelPlayfieldGestureRef: {},
    cancelTimelineGestureRef: {}, placement: { cancel: vi.fn() } };
  const subscription = source.match(/history\.subscribe\(\(\) => \{[^{}]*setDirty\(history\.dirty\);[^{}]*\}\)/)![0];
  const body = liveSyncSource.split('onReadOnlyChange: (readOnly) => {')[1].split(/,\s*onToast:/)[0];
  const [unsubscribe, update] = new Function(...Object.keys(deps),
    'return [' + subscription + ', readOnly => {' + body + ']')(...Object.values(deps));
  try {
    history.setReadOnly(true);
    update(true);
    update(false);
    expect([history.readOnly, liveReadOnlyRef.current, liveReadOnly]).toEqual([true, true, true]);
    history.setReadOnly(false);
    expect([history.readOnly, liveReadOnlyRef.current, liveReadOnly]).toEqual([false, false, false]);
  } finally { unsubscribe(); }
});

it('keeps outer events and redo history when a nested batch rolls back in reverse order', () => {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(beatmap);
  const title = beatmap.data.metadata.title;
  const rename = (from: string, to: string) => ({
    label: to,
    do: () => beatmap.setMetadataField('title', to),
    undo: () => beatmap.setMetadataField('title', from),
  });
  history.execute(rename(title, 'redo'));
  history.undo();
  history.markSaved();
  const revision = history.revision;
  const changes = vi.fn();
  beatmap.subscribeChanges(changes);
  beatmap.beginBatch();
  try {
    beatmap.setBookmarks([42]);
    expect(() => history.executeBatch([rename(title, 'one'), rename('one', 'two'),
      { label: 'fail', do: () => { throw new Error('stop'); }, undo: vi.fn() },
    ])).toThrow('stop');
    expect(changes).not.toHaveBeenCalled();
  } finally { beatmap.endBatch(); }
  expect(beatmap.data.metadata.title).toBe(title);
  expect(changes.mock.calls).toEqual([[[{ type: 'bookmarks-changed', before: [] }]]]);
  expect(history.revision).toBe(revision);
  expect(history.dirty).toBe(false);
  expect(history.canUndo).toBe(false);
  expect(history.canRedo).toBe(true);
  history.redo();
  expect(beatmap.data.metadata.title).toBe('redo');
});
