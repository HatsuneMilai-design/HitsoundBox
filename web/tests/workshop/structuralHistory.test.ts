import { describe, expect, it } from 'vitest';
import { DEFAULT_PATCH } from '@/workshop/model';
import { createTrack, workspaceDraft } from '@/workshop/workspace';
import { createWorkspaceHistory, workspaceHistoryReducer as reduce, type WorkspaceHistory } from '@/workshop/structuralHistory';

const start = () => createWorkspaceHistory({ version: 2, name: '组合', activeId: 'a', tracks: [createTrack(DEFAULT_PATCH, 'a')] });
const track = (state: WorkspaceHistory, id = 'a') => state.present.tracks.find(track => track.id === id)!;
function tune(state: WorkspaceHistory, id = 'a', gain = .2) {
  return reduce(state, { type: 'edit', id, action: { type: 'set', patch: { ...track(state, id).history.present, gain, name: `调音 ${id}` } } });
}

describe('结构撤销与每轨参数历史互不覆盖', () => {
  it('撤销加入组合只改勾选，保留后续调音、名称、琴键、组合名及可继续撤销的参数历史', () => {
    let state = reduce(start(), { type: 'include', id: 'a', value: false });
    state = tune(state);
    state = reduce(state, { type: 'note', note: 72 });
    state = reduce(state, { type: 'rename', name: '新组合' });
    const history = track(state).history;
    state = reduce(state, { type: 'undo-structure' });
    expect(track(state)).toMatchObject({ included: true, note: 72, history });
    expect(track(state).history).toBe(history);
    expect(workspaceDraft(state.present)).toMatchObject({ name: '新组合', tracks: [{ patch: { name: '调音 a', gain: .2 } }] });
    state = reduce(state, { type: 'edit', action: { type: 'undo' } });
    expect(track(state).history.present.gain).toBeUndefined();
    state = reduce(state, { type: 'redo-structure' });
    expect(track(state).included).toBe(false);
    expect(track(state).history.present.gain).toBeUndefined();
  });

  it('上移／下移只恢复顺序，保留选择及所有轨道后续编辑；重做也保留新参数', () => {
    let state = reduce(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = reduce(state, { type: 'move', id: 'b', dir: -1 });
    state = tune(tune(state, 'a'), 'b');
    state = reduce(state, { type: 'select', id: 'a' });
    state = reduce(state, { type: 'undo-structure' });
    expect(state.present.tracks.map(track => track.id)).toEqual(['a', 'b']);
    expect(state.present.activeId).toBe('a');
    state = tune(state, 'b', .5);
    state = reduce(state, { type: 'redo-structure' });
    expect(state.present.tracks.map(track => track.id)).toEqual(['b', 'a']);
    expect(track(state, 'a').history.present.gain).toBe(.2);
    expect(track(state, 'b').history.present.gain).toBe(.5);
  });

  it('撤销新增后重做恢复该轨最后编辑的内容，保留仍存在轨道的新编辑', () => {
    let state = reduce(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = tune(state, 'b');
    const b = track(state, 'b');
    state = reduce(state, { type: 'undo-structure' });
    expect(state.present.tracks).toHaveLength(1);
    state = tune(state, 'a', .7);
    state = reduce(state, { type: 'redo-structure' });
    expect(track(state, 'b')).toBe(b);
    expect(track(state, 'a').history.present.gain).toBe(.7);
    expect(state.present.activeId).toBe('a');
  });

  it('删除后撤销插回原位置，重做前的调音在下一次撤销中仍可找回', () => {
    let state = reduce(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = reduce(state, { type: 'add', track: createTrack(DEFAULT_PATCH, 'c') });
    state = reduce(state, { type: 'remove', id: 'b' });
    state = tune(state, 'c', .3);
    state = reduce(state, { type: 'undo-structure' });
    expect(state.present.tracks.map(track => track.id)).toEqual(['a', 'b', 'c']);
    state = tune(state, 'b', .6);
    state = reduce(reduce(state, { type: 'redo-structure' }), { type: 'undo-structure' });
    expect(track(state, 'b').history.present.gain).toBe(.6);
    expect(track(state, 'c').history.present.gain).toBe(.3);
  });

  it('换素材按来源切换各自调音历史，不回滚其它轨道；重做取撤销时的最新来源状态', () => {
    let state = reduce(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = tune(state, 'a', .3);
    const oldHistory = track(state).history;
    const sample = { name: 'new.wav', blob: new Blob(['audio']) };
    const buffer = { length: 32, numberOfChannels: 1 } as AudioBuffer;
    state = reduce(state, { type: 'replace-source', id: 'a', patch: { ...DEFAULT_PATCH, mode: 'sample' }, sample, buffer });
    state = tune(tune(state, 'a', .7), 'b', .8);
    state = reduce(state, { type: 'undo-structure' });
    expect(track(state).history).toBe(oldHistory);
    expect(track(state).sample).toBeNull();
    state = tune(state, 'a', .4);
    state = reduce(state, { type: 'redo-structure' });
    expect(track(state)).toMatchObject({ sample, buffer, history: { present: { gain: .7 } } });
    expect(track(state, 'b').history.present.gain).toBe(.8);
    state = reduce(state, { type: 'undo-structure' });
    expect(track(state).history.present.gain).toBe(.4);
  });

  it('结构操作结束参数手势，参数撤销仍回到手势开始值', () => {
    let state = reduce(start(), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = reduce(state, { type: 'edit', action: { type: 'begin' } });
    state = tune(state, 'b');
    state = reduce(state, { type: 'move', id: 'b', dir: -1 });
    expect(track(state, 'b').history.gesture).toBeNull();
    state = reduce(state, { type: 'undo-structure' });
    state = reduce(state, { type: 'edit', id: 'b', action: { type: 'undo' } });
    expect(track(state, 'b').history.present.gain).toBeUndefined();
  });

  it('非法操作不占历史，新结构操作清空重做，恢复工程清空全部结构历史，容量保持20步', () => {
    let state = start();
    expect(reduce(state, { type: 'remove', id: 'a' })).toBe(state);
    for (let i = 0; i < 30; i++) state = reduce(state, { type: 'include', id: 'a', value: i % 2 !== 0 });
    expect(state.past).toHaveLength(20);
    state = reduce(state, { type: 'undo-structure' });
    expect(state.future).toHaveLength(1);
    state = reduce(state, { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    expect(state.future).toHaveLength(0);
    state = reduce(state, { type: 'restore', state: start().present });
    expect(state.past).toHaveLength(0); expect(state.future).toHaveLength(0);
  });
});
