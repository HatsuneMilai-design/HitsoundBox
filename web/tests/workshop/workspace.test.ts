import { describe, expect, it } from 'vitest';
import { DEFAULT_PATCH, parseRecipe } from '@/workshop/model';
import { activeTrack, createTrack, createWorkspace, MAX_WORKSPACE_DECODED_BYTES, MAX_WORKSPACE_SAMPLE_BYTES, validateTrackAddition, workspaceDraft, workspaceReducer, type RuntimeTrack, type WorkspaceState } from '@/workshop/workspace';

const start = (): WorkspaceState => ({ version: 2, name: '组合', activeId: 'a', tracks: [createTrack(DEFAULT_PATCH, 'a')] });
const blobOfSize = (size: number): Blob => Object.defineProperty(new Blob(), 'size', { value: size });
const withBytes = (id: string, size: number): RuntimeTrack => ({ ...createTrack(DEFAULT_PATCH, id), sample: { name: `${id}.wav`, blob: blobOfSize(size) } });
const withDecoded = (id: string, bytes: number): RuntimeTrack => ({ ...createTrack(DEFAULT_PATCH, id), buffer: { length: bytes / 4, numberOfChannels: 1 } as AudioBuffer });

describe('多音效工作区与独立调音', () => {
  it('每组有独立配方，旧配方不附加音量字段；音量0与2往返有效', () => {
    const state = createWorkspace(), a = createTrack(), b = createTrack();
    expect(state.tracks).toHaveLength(1); expect(activeTrack(state).id).toBe(state.activeId);
    expect(a.history.present.layers).not.toBe(b.history.present.layers);
    expect(a.history.present.effects).not.toBe(DEFAULT_PATCH.effects);
    expect(parseRecipe(JSON.stringify(DEFAULT_PATCH))).not.toHaveProperty('gain');
    for (const gain of [0, .25, 1, 2]) expect(parseRecipe(JSON.stringify({ ...DEFAULT_PATCH, gain })).gain).toBe(gain);
    for (const gain of [-.1, 2.01, '1', null]) expect(() => parseRecipe(JSON.stringify({ ...DEFAULT_PATCH, gain }))).toThrow();
  });
  it('切换结束原组滑块手势，每组音量、撤销、音高及是否参与组合互不影响', () => {
    let state = workspaceReducer(start(), { type: 'add', track: createTrack({ ...DEFAULT_PATCH, tune: 7 }, 'b') });
    state = workspaceReducer(state, { type: 'select', id: 'a' });
    state = workspaceReducer(state, { type: 'edit', action: { type: 'begin' } });
    state = workspaceReducer(state, { type: 'edit', action: { type: 'set', patch: { ...activeTrack(state).history.present, gain: .4 } } });
    state = workspaceReducer(state, { type: 'select', id: 'b' });
    expect(state.tracks[0].history.gesture).toBeNull(); expect(state.tracks[0].history.past).toHaveLength(1);
    state = workspaceReducer(state, { type: 'note', id: 'a', note: 72 });
    state = workspaceReducer(state, { type: 'include', id: 'a', value: false });
    expect(activeTrack(state).history.present.tune).toBe(7); expect(activeTrack(state).note).toBe(60);
    expect(state.tracks[0].note).toBe(72); expect(state.tracks[0].included).toBe(false);
    state = workspaceReducer(state, { type: 'edit', id: 'a', action: { type: 'undo' } });
    expect(state.tracks[0].history.present).not.toHaveProperty('gain');
    expect(state.tracks[0].note).toBe(72); expect(activeTrack(state).history.present.tune).toBe(7);
    state = workspaceReducer(state, { type: 'select', id: 'a' });
    expect(activeTrack(state).included).toBe(false);
  });
  it('上移 / 下移交换相邻组，越界或无效 ID 保持现状', () => {
    let state = workspaceReducer(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = workspaceReducer(state, { type: 'add', track: createTrack(DEFAULT_PATCH, 'c') });
    state = workspaceReducer(state, { type: 'move', id: 'c', dir: -1 });
    expect(state.tracks.map(track => track.id)).toEqual(['a', 'c', 'b']);
    const atTop = workspaceReducer(state, { type: 'move', id: 'a', dir: -1 });
    expect(atTop).toBe(state);
    const atBottom = workspaceReducer(state, { type: 'move', id: 'b', dir: 1 });
    expect(atBottom).toBe(state);
    expect(workspaceReducer(state, { type: 'move', id: 'missing', dir: 1 })).toBe(state);
  });

  it('删除当前组选相邻组，删除最后一组、无效ID或非法编辑保留现状', () => {
    let state = workspaceReducer(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = workspaceReducer(state, { type: 'add', track: createTrack(DEFAULT_PATCH, 'c') });
    state = workspaceReducer(state, { type: 'select', id: 'b' });
    state = workspaceReducer(state, { type: 'remove', id: 'b' });
    expect(state.activeId).toBe('c'); expect(state.tracks.map(track => track.id)).toEqual(['a', 'c']);
    state = workspaceReducer(state, { type: 'remove', id: 'c' });
    for (const action of [{ type: 'remove', id: 'a' }, { type: 'select', id: 'missing' }, { type: 'note', note: 128 }, { type: 'edit', action: { type: 'set', patch: { ...DEFAULT_PATCH, gain: 3 } } }] as const) expect(workspaceReducer(state, action)).toBe(state);
  });
  it('替换一组来源不改变其它组，缓存快照仅包含创作参数与素材', () => {
    let state = workspaceReducer(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    const sample = { name: 'kick.wav', blob: new Blob(['wave']) }, buffer = { length: 10, numberOfChannels: 2 } as AudioBuffer;
    state = workspaceReducer(state, { type: 'replace-source', id: 'a', patch: { ...DEFAULT_PATCH, mode: 'sample', name: 'kick', gain: .5 }, sample, buffer });
    expect(state.tracks[0].sample).toBe(sample); expect(state.tracks[1].sample).toBeNull();
    const draft = workspaceDraft(state);
    expect(draft.tracks[0].patch.gain).toBe(.5); expect(draft.tracks[0].sample?.blob).toBe(sample.blob);
    expect(draft.tracks[0]).not.toHaveProperty('history'); expect(draft.tracks[0]).not.toHaveProperty('buffer');
    expect(draft.activeId).toBe('b');
  });
});

describe('多音效工作区资源限制', () => {
  it('最多16组，重复ID与超额动作不进入工作区', () => {
    let state = start();
    for (let i = 1; i < 16; i++) state = workspaceReducer(state, { type: 'add', track: createTrack(DEFAULT_PATCH, `track-${i}`) });
    expect(state.tracks).toHaveLength(16);
    const extra = createTrack(DEFAULT_PATCH, 'extra');
    expect(() => validateTrackAddition(state, extra)).toThrow('16');
    expect(workspaceReducer(state, { type: 'add', track: extra })).toBe(state);
    expect(() => validateTrackAddition(start(), createTrack(DEFAULT_PATCH, 'a'))).toThrow();
  });
  it('原始素材与解码内存分别计算，刚好128MiB通过，超过时整次添加或替换失败', () => {
    let source = start();
    for (let i = 0; i < 6; i++) source = workspaceReducer(source, { type: 'add', track: withBytes(`source-${i}`, 20 * 1024 * 1024) });
    source = workspaceReducer(source, { type: 'add', track: withBytes('last', 8 * 1024 * 1024) });
    expect(source.tracks.reduce((sum, track) => sum + (track.sample?.blob.size ?? 0), 0)).toBe(MAX_WORKSPACE_SAMPLE_BYTES);
    expect(() => validateTrackAddition(source, withBytes('too-much', 1))).toThrow('原始');
    expect(workspaceReducer(source, { type: 'replace-source', id: 'a', patch: DEFAULT_PATCH, sample: { name: 'a.wav', blob: blobOfSize(1) }, buffer: null })).toBe(source);
    const decoded = workspaceReducer(start(), { type: 'add', track: withDecoded('large', MAX_WORKSPACE_DECODED_BYTES) });
    expect(decoded.tracks).toHaveLength(2);
    expect(() => validateTrackAddition(decoded, withDecoded('extra', 4))).toThrow('解码');
    expect(() => validateTrackAddition(start(), withBytes('big-file', 20 * 1024 * 1024 + 1))).toThrow('20');
  });
});
