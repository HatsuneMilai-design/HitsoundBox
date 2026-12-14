// 离开守卫（2026-10-08：编辑器编辑过但没保存时，点「← 返回」/ 浏览器后退要先弹窗问是否保存）。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestLeave, setLeaveGuard } from '@/lib/leaveGuard';
import { useStore } from '@/store';

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe('requestLeave', () => {
  it('没有守卫 → 立即执行、返回 true', () => {
    const go = vi.fn();
    expect(requestLeave(go)).toBe(true);
    expect(go).toHaveBeenCalledOnce();
  });

  it('守卫拦下 → 不执行、返回 false；守卫拿到 proceed，之后调用才真正离开', () => {
    let held: (() => void) | null = null;
    cleanup = setLeaveGuard((proceed) => {
      held = proceed;
      return true;
    });
    const go = vi.fn();
    expect(requestLeave(go)).toBe(false);
    expect(go).not.toHaveBeenCalled();
    held!();
    expect(go).toHaveBeenCalledOnce();
  });

  it('守卫放行（返回 false）→ 立即执行', () => {
    cleanup = setLeaveGuard(() => false);
    const go = vi.fn();
    expect(requestLeave(go)).toBe(true);
    expect(go).toHaveBeenCalledOnce();
  });

  it('解绑只清掉自己（后注册的守卫不受先注册者解绑影响）', () => {
    const offA = setLeaveGuard(() => true);
    cleanup = setLeaveGuard(() => true);
    offA();
    expect(requestLeave(vi.fn())).toBe(false);
  });
});

describe('store 换页面过守卫', () => {
  it('离开编辑器被拦下 → 页面不变，setRoute 返回 false；确认后才切过去', () => {
    useStore.setState({ view: 'editor', viewUserId: null });
    let held: (() => void) | null = null;
    cleanup = setLeaveGuard((proceed) => {
      held = proceed;
      return true;
    });
    useStore.getState().setView('library');
    expect(useStore.getState().view).toBe('editor');
    expect(useStore.getState().setRoute({ view: 'profile', viewUserId: null })).toBe(false);
    held!();
    expect(useStore.getState().view).toBe('profile');
  });

  it('同一页面内（编辑器 → 编辑器）不问守卫', () => {
    useStore.setState({ view: 'editor', viewUserId: null });
    const guard = vi.fn(() => true);
    cleanup = setLeaveGuard(guard);
    expect(useStore.getState().setRoute({ view: 'editor', viewUserId: null })).toBe(true);
    expect(guard).not.toHaveBeenCalled();
  });
});
