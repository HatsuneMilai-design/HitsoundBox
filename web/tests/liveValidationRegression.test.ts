import { describe, it, expect } from 'vitest';
import { isValidLiveAssetRefInput, isValidLiveHitObject, isValidLiveOp, isValidLiveSampleSource } from '@/editor/live/protocol';
import { parseLiveStoredDifficulty, resolveLiveBackgroundRef } from '@/editor/live/liveDifficulty';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';

describe('live validation regressions', () => {
  it('rejects unsafe library references and malformed sample data', () => {
    for (const entryKey of ['../x', 'a|b', 'https://x', '/x', 'a\\b']) {
      expect(isValidLiveOp({ kind: 'set-sample-file', key: 'x', source: { kind: 'library', entryKey } })).toBe(false);
    }
    expect(isValidLiveHitObject({ id: 'x', kind: 'circle', time: 0, x: 0, y: 0, hitSound: { clap: 'yes' } })).toBe(false);
    expect(isValidLiveHitObject({ id: 'x', kind: 'circle', time: 0, x: 0, y: 0, hitSample: { rawFilename: '../x' } })).toBe(false);
  });
  it('rejects invalid objects in stored difficulty', () => {
    const bm = createEmptyBeatmapData();
    bm.hitObjects = [{ id: 'x', kind: 'circle', time: 0, x: 0, y: 0, hitSound: { clap: 'yes' } } as never];
    expect(() => parseLiveStoredDifficulty(JSON.stringify({ kind: 'beatmap', beatmap: bm }))).toThrow();
  });
  it('prioritizes exact background files and ignores prototype keys', () => {
    const main = { filename: 'bg.png', sha256: 'a'.repeat(64), size: 1 };
    const other = { filename: 'folder/bg.png', sha256: 'b'.repeat(64), size: 1 };
    const assets = { audio: null, background: main, backgroundFiles: { 'folder/bg.png': other }, embeddedSamples: {} };
    expect(resolveLiveBackgroundRef('folder/bg.png', assets)).toEqual(other);
    expect(resolveLiveBackgroundRef('constructor', assets)).toBeNull();
  });
  it('keeps remote retimed objects sorted', () => {
    const data = createEmptyBeatmapData();
    const make = (id: string, time: number) => ({ id, kind: 'circle' as const, time, x: 0, y: 0, newCombo: false, comboOffset: 0, hitSound: { whistle: false, finish: false, clap: false }, hitSample: { normalSet: 'normal' as const, additionSet: 'normal' as const, customIndex: 0, volume: 0 } });
    data.hitObjects = [make('a', 10), make('b', 20)];
    const beatmap = new EditorBeatmap(data);
    applyRemoteOpToBeatmap(beatmap, { kind: 'patch-objects', patches: [{ id: 'a', time: 30 }] });
    expect(beatmap.objects.map(o => o.id)).toEqual(['b', 'a']);
  });
  it('accepts safe subdirectory embedded sample paths while rejecting traversal and reserved segments', () => {
    expect(isValidLiveSampleSource({ kind: 'embedded', filename: 'fx/snare.wav' })).toBe(true);
    expect(isValidLiveAssetRefInput({ filename: 'fx/snare.wav', sha256: 'a'.repeat(64), size: 12 })).toBe(true);
    for (const bad of ['../snare.wav', 'fx/../snare.wav', '/fx/snare.wav', 'fx\\snare.wav', 'fx//snare.wav', 'C:snare.wav', 'fx/con.wav']) {
      expect(isValidLiveSampleSource({ kind: 'embedded', filename: bad })).toBe(false);
      expect(isValidLiveAssetRefInput({ filename: bad, sha256: 'a'.repeat(64), size: 12 })).toBe(false);
    }
  });
});
