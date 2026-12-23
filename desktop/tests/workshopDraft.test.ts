import { expect, it, vi } from 'vitest';
import { flushUntilClean, loadWorkspaceDraft, WorkspaceDraftWriter } from '@/workshop/storage';
import { createWorkspace, hasWorkspaceDraftChanges, workspaceDraft, workspaceReducer } from '@/workshop/workspace';

const db = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), transaction: vi.fn(), close: vi.fn() }));
vi.mock('idb', () => ({ openDB: async () => db }));

it('桌面退出前只能提交基于当前组合版本的修改，冲突后仍为未保存', async () => {
  const draft = workspaceDraft(createWorkspace());
  let current = { ...draft, revision: 4 };
  const store = { get: vi.fn(async () => current), put: vi.fn(async value => { current = value; }) };
  db.get.mockResolvedValue(current);
  db.transaction.mockReturnValue({ store, done: Promise.resolve() });
  const base = (await loadWorkspaceDraft())!.revision;
  const first = new WorkspaceDraftWriter(undefined, undefined, base);
  const other = new WorkspaceDraftWriter(undefined, undefined, base);
  first.schedule({ ...draft, name: '已保存' });
  await flushUntilClean(first);
  other.schedule({ ...draft, name: '冲突' });
  await expect(flushUntilClean(other)).rejects.toMatchObject({ name: 'WorkspaceDraftConflictError' });
  expect(other.dirty).toBe(true);
  expect(current).toMatchObject({ revision: 5, name: '已保存' });
  expect(db.transaction).toHaveBeenCalledWith('draft', 'readwrite');
  expect(store.get).toHaveBeenCalledWith('current');
  expect(store.put).toHaveBeenCalledOnce();
  expect(db.put).not.toHaveBeenCalled();
});

it('桌面退出检测忽略试听和手势状态，同时识别尚未执行自动保存的编辑', () => {
  const base = createWorkspace();
  const preview = workspaceReducer(base, { type: 'note', note: 71 });
  const gesture = workspaceReducer(preview, { type: 'edit', action: { type: 'begin' } });
  expect(hasWorkspaceDraftChanges(base, gesture)).toBe(false);
  const changed = workspaceReducer(gesture, { type: 'include', id: base.activeId, value: false });
  expect(hasWorkspaceDraftChanges(base, changed)).toBe(true);
  expect(hasWorkspaceDraftChanges(base, workspaceReducer(base, { type: 'rename', name: '组合' }))).toBe(true);
  const patch = { ...base.tracks[0].history.present, gain: .37 };
  expect(hasWorkspaceDraftChanges(base, workspaceReducer(base, { type: 'edit', action: { type: 'set', patch } }))).toBe(true);
});
