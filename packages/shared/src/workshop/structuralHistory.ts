import { createWorkspace, workspaceReducer, type RuntimeTrack, type WorkspaceAction, type WorkspaceState } from './workspace';

type Source = Pick<RuntimeTrack, 'history' | 'sample' | 'buffer' | 'note'>;
type Change =
  | { type: 'insert'; track: RuntimeTrack; index: number }
  | { type: 'remove'; id: string }
  | { type: 'include'; id: string; value: boolean }
  | { type: 'move'; id: string; dir: -1 | 1 }
  | { type: 'source'; id: string; source: Source };

export interface WorkspaceHistory { present: WorkspaceState; past: Change[]; future: Change[] }
export type WorkspaceHistoryAction = WorkspaceAction | { type: 'undo-structure' } | { type: 'redo-structure' };
const LIMIT = 20;
function sourceOf({ history, sample, buffer, note }: RuntimeTrack): Source { return { history, sample, buffer, note }; }

export function createWorkspaceHistory(present = createWorkspace()): WorkspaceHistory {
  return { present, past: [], future: [] };
}

/** 只记操作涉及的字段；撤销时从当前状态生成反向操作，保留操作之后的调音。 */
function inverse(change: Change, state: WorkspaceState): Change | null {
  if (change.type === 'insert') return { type: 'remove', id: change.track.id };
  const index = state.tracks.findIndex(track => track.id === change.id);
  if (index < 0) return null;
  const track = state.tracks[index];
  switch (change.type) {
    case 'remove': return { type: 'insert', track, index };
    case 'include': return { ...change, value: track.included };
    case 'move': return { ...change, dir: change.dir === 1 ? -1 : 1 };
    case 'source': return { ...change, source: sourceOf(track) };
  }
}

function apply(state: WorkspaceState, change: Change): WorkspaceState {
  if (change.type === 'insert') {
    if (state.tracks.some(track => track.id === change.track.id)) return state;
    const tracks = state.tracks.slice();
    tracks.splice(change.index, 0, change.track);
    return workspaceReducer(state, { type: 'restore', state: { ...state, tracks } });
  }
  if (change.type === 'source') {
    const tracks = state.tracks.map(track => track.id === change.id ? { ...track, ...change.source } : track);
    return workspaceReducer(state, { type: 'restore', state: { ...state, tracks } });
  }
  return workspaceReducer(state, change);
}

function undoFor(action: WorkspaceAction, before: WorkspaceState): Change | null {
  if (action.type === 'add') return { type: 'remove', id: action.track.id };
  if (action.type === 'replace-source') {
    const track = before.tracks.find(track => track.id === action.id);
    return track ? { type: 'source', id: action.id, source: sourceOf(track) } : null;
  }
  if (action.type === 'remove' || action.type === 'include' || action.type === 'move') return inverse(action, before);
  return null;
}

export function workspaceHistoryReducer(state: WorkspaceHistory, action: WorkspaceHistoryAction): WorkspaceHistory {
  if (action.type === 'undo-structure' || action.type === 'redo-structure') {
    const from = action.type === 'undo-structure' ? 'past' : 'future';
    const to = from === 'past' ? 'future' : 'past';
    if (!state[from].length) return state;
    // 完成正在进行的参数手势，再保存重做内容，避免把悬空手势带回工作区。
    const current = workspaceReducer(state.present, { type: 'restore', state: state.present });
    const stack = state[from].slice();
    while (stack.length > 0) {
      const change = stack.pop()!;
      const reverse = inverse(change, current);
      if (!reverse) continue;
      const present = apply(current, change);
      if (present === current) continue;
      const reversed = [...state[to], reverse].slice(-LIMIT);
      return from === 'past' ? { present, past: stack, future: reversed } : { present, past: reversed, future: stack };
    }
    // 顶部无法恢复（例如触及 128 MiB 预算上限）时丢弃失效记录，避免撤销栈永久卡死。
    return from === 'past' ? { ...state, past: stack } : { ...state, future: stack };
  }
  const present = workspaceReducer(state.present, action);
  if (action.type === 'restore') return createWorkspaceHistory(present);
  if (present === state.present) return state;
  const undo = undoFor(action, state.present);
  return undo
    ? { present, past: [...state.past, undo].slice(-LIMIT), future: [] }
    : { ...state, present };
}
