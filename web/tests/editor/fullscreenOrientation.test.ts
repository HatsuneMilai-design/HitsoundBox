import { describe, expect, it, vi } from 'vitest';
import { createFullscreenOrientationController } from '@/editor/input/fullscreenOrientation';

function fullscreenDoc() {
  const events = new EventTarget();
  const state = {
    documentElement: {} as HTMLElement,
    fullscreenElement: null as Element | null,
    addEventListener: vi.fn(events.addEventListener.bind(events)),
    removeEventListener: vi.fn(events.removeEventListener.bind(events)),
  };
  return {
    state,
    doc: state as unknown as Document,
    enter() { state.fullscreenElement = state.documentElement; },
    leave() {
      state.fullscreenElement = null;
      events.dispatchEvent(new Event('fullscreenchange'));
    },
    change() { events.dispatchEvent(new Event('fullscreenchange')); },
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('整页全屏的横屏锁定', () => {
  it('普通页面或其他元素全屏时不尝试旋转，也不清理其他方向锁', async () => {
    const { doc, state } = fullscreenDoc();
    const orientation = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    expect(await controller.lockLandscape()).toEqual({ status: 'cancelled' });
    state.fullscreenElement = {} as Element;
    expect(await controller.lockLandscape()).toEqual({ status: 'cancelled' });
    controller.dispose();
    expect(orientation.lock).not.toHaveBeenCalled();
    expect(orientation.unlock).not.toHaveBeenCalled();
  });

  it('确认整页已经全屏后才向浏览器请求 landscape', async () => {
    const { doc, enter } = fullscreenDoc();
    const orientation = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    enter();
    expect(await controller.lockLandscape()).toEqual({ status: 'locked' });
    expect(orientation.lock).toHaveBeenCalledWith('landscape');
    controller.dispose();
  });

  it('没有 API 或没有解除 API 时报告 unsupported，保持已经成功的全屏', async () => {
    const { doc, enter, state } = fullscreenDoc();
    enter();
    for (const orientation of [undefined, {}, { unlock: vi.fn() }, { lock: vi.fn(async () => {}) }]) {
      const controller = createFullscreenOrientationController(doc, orientation);
      expect(await controller.lockLandscape()).toEqual({ status: 'unsupported' });
      controller.dispose();
    }
    expect(state.fullscreenElement).toBe(state.documentElement);
  });

  it.each([
    [new Error('permission denied'), 'failed'],
    [Object.assign(new Error('no orientation lock'), { name: 'NotSupportedError' }), 'unsupported'],
  ])('锁方向被拒绝时报告原因而不退出全屏或调用全局解锁', async (error, status) => {
    const { doc, enter, state } = fullscreenDoc();
    enter();
    const orientation = { lock: vi.fn(async () => { throw error; }), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    expect(await controller.lockLandscape()).toEqual({ status });
    expect(state.fullscreenElement).toBe(state.documentElement);
    controller.dispose();
    expect(orientation.unlock).not.toHaveBeenCalled();
  });

  it('连续点击同一次全屏只发一个请求；已经锁定后也不重复请求', async () => {
    const { doc, enter } = fullscreenDoc();
    enter();
    const pending = deferred();
    const orientation = { lock: vi.fn(() => pending.promise), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    const first = controller.lockLandscape();
    const second = controller.lockLandscape();
    expect(first).toBe(second);
    expect(orientation.lock).toHaveBeenCalledTimes(1);
    pending.resolve();
    expect(await first).toEqual({ status: 'locked' });
    expect(await controller.lockLandscape()).toEqual({ status: 'locked' });
    expect(orientation.lock).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('浏览器退出全屏会释放已成功的方向锁；后续 dispose 不重复解锁', async () => {
    const { doc, enter, leave } = fullscreenDoc();
    enter();
    const orientation = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    await controller.lockLandscape();
    leave();
    controller.dispose();
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
  });

  it('退出时取消正在处理的方向请求，稍后的拒绝不生成错误提示', async () => {
    const { doc, enter, leave } = fullscreenDoc();
    enter();
    const pending = deferred();
    const orientation = { lock: vi.fn(() => pending.promise), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    const result = controller.lockLandscape();
    leave();
    pending.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
    expect(await result).toEqual({ status: 'cancelled' });
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it.each(['resolve', 'reject'] as const)('退出后再次进入时，旧请求的 %s 不会解除新锁', async (settlement) => {
    const { doc, enter, leave } = fullscreenDoc();
    enter();
    const old = deferred();
    const next = deferred();
    const orientation = { lock: vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    const oldResult = controller.lockLandscape();
    leave();
    enter();
    const nextResult = controller.lockLandscape();
    next.resolve();
    expect(await nextResult).toEqual({ status: 'locked' });
    if (settlement === 'resolve') old.resolve();
    else old.reject(new Error('old failure'));
    expect(await oldResult).toEqual({ status: 'cancelled' });
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
    controller.release();
    expect(orientation.unlock).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it('旧控制器卸载不能解锁新的编辑器控制器，旧请求也不会报告成功', async () => {
    const { doc, enter } = fullscreenDoc();
    enter();
    const old = deferred();
    const orientation = { lock: vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(undefined), unlock: vi.fn() };
    const previous = createFullscreenOrientationController(doc, orientation);
    const previousResult = previous.lockLandscape();
    const current = createFullscreenOrientationController(doc, orientation);
    expect(await current.lockLandscape()).toEqual({ status: 'locked' });
    previous.dispose();
    old.resolve();
    expect(await previousResult).toEqual({ status: 'cancelled' });
    expect(orientation.unlock).not.toHaveBeenCalled();
    current.dispose();
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
  });

  it('全屏目标换成其他元素时自动释放自己持有的锁', async () => {
    const { doc, state, enter, change } = fullscreenDoc();
    enter();
    const orientation = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    await controller.lockLandscape();
    state.fullscreenElement = {} as Element;
    change();
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('锁成功前全屏已消失，即便未收到事件也会清理并返回 cancelled', async () => {
    const { doc, state, enter } = fullscreenDoc();
    enter();
    const pending = deferred();
    const orientation = { lock: vi.fn(() => pending.promise), unlock: vi.fn() };
    const controller = createFullscreenOrientationController(doc, orientation);
    const result = controller.lockLandscape();
    state.fullscreenElement = null;
    pending.resolve();
    expect(await result).toEqual({ status: 'cancelled' });
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('卸载解绑、取消请求，解除 API 抛错不会打断清理', async () => {
    const { doc, enter, state } = fullscreenDoc();
    enter();
    const pending = deferred();
    const orientation = { lock: vi.fn(() => pending.promise), unlock: vi.fn(() => { throw new Error('inactive'); }) };
    const controller = createFullscreenOrientationController(doc, orientation);
    const result = controller.lockLandscape();
    expect(() => controller.dispose()).not.toThrow();
    pending.resolve();
    expect(await result).toEqual({ status: 'cancelled' });
    expect(state.removeEventListener).toHaveBeenCalledWith('fullscreenchange', expect.any(Function));
    expect(await controller.lockLandscape()).toEqual({ status: 'cancelled' });
    expect(orientation.lock).toHaveBeenCalledTimes(1);
    controller.dispose();
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
  });
});
