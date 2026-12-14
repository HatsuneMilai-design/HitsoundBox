import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorReturnHistoryState, requestEditorReturn, consumeEditorReturn } from '@/lib/editorReturn';
import { setLeaveGuard } from '@/lib/leaveGuard';

let current: URL;
let state: unknown;
let back: ReturnType<typeof vi.fn>;
let release: (() => void) | undefined;
beforeEach(() => {
  current = new URL('https://local.test/changelog');
  state = null;
  back = vi.fn();
  vi.stubGlobal('window', { get location() { return current; }, history: { get state() { return state; }, length: 4, back } });
  consumeEditorReturn();
});
afterEach(() => { release?.(); release = undefined; consumeEditorReturn(); vi.unstubAllGlobals(); });
describe('编辑器返回原页面', () => {
  it('未保存时不提前后退，确认后只后退一次且只授权精确的目标地址', () => {
    state = editorReturnHistoryState(); current = new URL('https://local.test/editor');
    let proceed!: () => void;
    const guard = vi.fn(next => { proceed = next; return true; });
    release = setLeaveGuard(guard);
    requestEditorReturn(vi.fn());
    expect(back).not.toHaveBeenCalled(); expect(current.pathname).toBe('/editor');
    proceed(); requestEditorReturn(vi.fn());
    expect(back).toHaveBeenCalledOnce(); expect(guard).toHaveBeenCalledOnce();
    current = new URL('https://local.test/changelog');
    expect(consumeEditorReturn()).toBe(true); expect(consumeEditorReturn()).toBe(false);
  });
  it('首页目录、搜索、筛选和 hash 原样保留，包括编辑器刷新后的历史状态', () => {
    current = new URL('https://local.test/?library=7&category=drums&q=snare&format=wav#library');
    state = JSON.parse(JSON.stringify(editorReturnHistoryState()));
    current = new URL('https://local.test/editor');
    requestEditorReturn(vi.fn()); expect(back).toHaveBeenCalledOnce();
    current = new URL('https://local.test/?library=7&category=drums&q=snare&format=wav#library');
    expect(consumeEditorReturn()).toBe(true);
  });
  it.each(['/workshop', '/user/42', '/me', '/admin/files'])('保留具体站内来源 %s', pathname => {
    current = new URL(pathname, current); state = editorReturnHistoryState();
    current = new URL('https://local.test/editor'); requestEditorReturn(vi.fn());
    current = new URL(pathname, current); expect(consumeEditorReturn()).toBe(true);
  });
  it('其它 popstate 不能复用已经通过的返回许可', () => {
    state = editorReturnHistoryState(); current = new URL('https://local.test/editor');
    requestEditorReturn(vi.fn()); current = new URL('https://local.test/workshop');
    expect(consumeEditorReturn()).toBe(false);
    current = new URL('https://local.test/changelog'); expect(consumeEditorReturn()).toBe(false);
  });
  it.each([null, { oslEditorReturn: { url: 'https://elsewhere.test/' } }, { oslEditorReturn: { url: '/editor' } }, { oslEditorReturn: { url: '/api/auth/osu' } }])('无可靠站内来源时使用主页回退 %j', value => {
    state = value; current = new URL('https://local.test/editor'); const fallback = vi.fn();
    requestEditorReturn(fallback); expect(fallback).toHaveBeenCalledOnce(); expect(back).not.toHaveBeenCalled();
  });
});
