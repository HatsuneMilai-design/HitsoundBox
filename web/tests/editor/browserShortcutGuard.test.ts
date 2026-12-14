// 全屏屏蔽浏览器快捷键（2026-10-08 用户要求「尝试屏蔽掉浏览器自带的所有快捷键」）：
// - 全屏 + Keyboard Lock（Chrome / Edge）：Ctrl+W / Ctrl+T 这类平时网页拦不住的组合也交给页面；
// - 全屏期间捕获阶段 keydown 拦下浏览器默认动作（preventDefault，不 stopPropagation——
//   编辑器自己的快捷键照常收到事件）；
// - 输入框里打字 / 复制粘贴 / 撤销 / 光标移动照常（AltGr = Ctrl+Alt 出字符也放行）。

import { describe, expect, it, vi } from 'vitest';
import {
  attachBrowserShortcutGuard,
  enterEditorFullscreen as enterFullscreen,
  exitEditorFullscreen,
  shouldBlockBrowserKey,
} from '@/editor/input/browserShortcutGuard';

const enterEditorFullscreen = enterFullscreen;

const key = (k: string, mods: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
  key: k,
  ctrlKey: !!mods.ctrl,
  metaKey: !!mods.meta,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
});

describe('shouldBlockBrowserKey：编辑区（非输入框）', () => {
  it.each([
    ['Ctrl+R 刷新', key('r', { ctrl: true })],
    ['Ctrl+W 关标签', key('w', { ctrl: true })],
    ['Ctrl+T 新标签', key('t', { ctrl: true })],
    ['Ctrl+S 存网页', key('s', { ctrl: true })],
    ['Ctrl+F 查找', key('f', { ctrl: true })],
    ['Ctrl+P 打印', key('p', { ctrl: true })],
    ['Ctrl+Shift+I 开发者工具', key('I', { ctrl: true, shift: true })],
    ['Ctrl+Z（编辑器撤销照常收到，浏览器默认被拦）', key('z', { ctrl: true })],
    ['Cmd+W（mac）', key('w', { meta: true })],
    ['Alt+← 后退', key('ArrowLeft', { alt: true })],
    ['Alt+W（编辑器 Additions 快捷键照常收到）', key('w', { alt: true })],
    ['F5 刷新', key('F5')],
    ['F11', key('F11')],
    ['F12', key('F12')],
    ['单按 Alt（Firefox 菜单栏）', key('Alt')],
    ['Win / Cmd 键', key('Meta')],
    ['/ 快速查找（Firefox）', key('/')],
    ["' 快速查找链接（Firefox）", key("'")],
  ])('拦下：%s', (_label, e) => {
    expect(shouldBlockBrowserKey(e, false)).toBe(true);
  });

  it.each([
    ['普通字母（编辑器 W/E/R）', key('w')],
    ['Shift+W（SampleSet 快捷键）', key('W', { shift: true })],
    ['Space（编辑器自己处理播放）', key(' ')],
    ['Tab（节点循环 / 焦点切换）', key('Tab')],
    ['Esc（取消选择；按住 Esc 退出全屏是浏览器规定）', key('Escape')],
    ['方向键', key('ArrowLeft')],
    ['Delete', key('Delete')],
  ])('放行：%s', (_label, e) => {
    expect(shouldBlockBrowserKey(e, false)).toBe(false);
  });
});

describe('shouldBlockBrowserKey：输入框里', () => {
  it.each([
    ['打字', key('a')],
    ['Ctrl+A 全选', key('a', { ctrl: true })],
    ['Ctrl+C 复制', key('c', { ctrl: true })],
    ['Ctrl+V 粘贴', key('v', { ctrl: true })],
    ['Ctrl+X 剪切', key('x', { ctrl: true })],
    ['Ctrl+Z 撤销', key('z', { ctrl: true })],
    ['Ctrl+Shift+Z 重做', key('Z', { ctrl: true, shift: true })],
    ['Ctrl+Y 重做', key('y', { ctrl: true })],
    ['Ctrl+← 按词移动', key('ArrowLeft', { ctrl: true })],
    ['Ctrl+Backspace 删词', key('Backspace', { ctrl: true })],
    ['AltGr 出字符（Windows = Ctrl+Alt）', key('@', { ctrl: true, alt: true })],
    ['Alt+数字等字符输入', key('1', { alt: true })],
    ['/ 照常输入', key('/')],
  ])('放行：%s', (_label, e) => {
    expect(shouldBlockBrowserKey(e, true)).toBe(false);
  });

  it.each([
    ['Ctrl+R 刷新', key('r', { ctrl: true })],
    ['Ctrl+W 关标签', key('w', { ctrl: true })],
    ['Ctrl+S', key('s', { ctrl: true })],
    ['F5', key('F5')],
    ['Alt+← 后退', key('ArrowLeft', { alt: true })],
  ])('仍拦下：%s', (_label, e) => {
    expect(shouldBlockBrowserKey(e, true)).toBe(true);
  });
});

describe('attachBrowserShortcutGuard：全屏期间捕获阶段拦默认动作', () => {
  function fakeWindow() {
    const calls: { type: string; fn: (e: unknown) => void; capture: unknown }[] = [];
    return {
      win: {
        addEventListener: (type: string, fn: (e: unknown) => void, capture: unknown) => calls.push({ type, fn, capture }),
        removeEventListener: (type: string, fn: (e: unknown) => void) => {
          const i = calls.findIndex((c) => c.type === type && c.fn === fn);
          if (i >= 0) calls.splice(i, 1);
        },
      } as unknown as Window,
      calls,
    };
  }
  const event = (k: ReturnType<typeof key>, target: unknown = { tagName: 'CANVAS', isContentEditable: false }) => ({
    ...k,
    target,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });

  it('挂在捕获阶段；激活时拦 Ctrl+R、不拦普通键，且不阻止事件继续传给编辑器', () => {
    const { win, calls } = fakeWindow();
    attachBrowserShortcutGuard(win, () => true);
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe('keydown');
    expect(calls[0].capture).toBe(true);
    const ctrlR = event(key('r', { ctrl: true }));
    calls[0].fn(ctrlR);
    expect(ctrlR.preventDefault).toHaveBeenCalled();
    expect(ctrlR.stopPropagation).not.toHaveBeenCalled();
    const w = event(key('w'));
    calls[0].fn(w);
    expect(w.preventDefault).not.toHaveBeenCalled();
  });

  it('未激活（不在全屏）→ 什么都不拦；输入框里的 Ctrl+C 放行；解绑后监听移除', () => {
    const { win, calls } = fakeWindow();
    let active = false;
    const detach = attachBrowserShortcutGuard(win, () => active);
    const ctrlR = event(key('r', { ctrl: true }));
    calls[0].fn(ctrlR);
    expect(ctrlR.preventDefault).not.toHaveBeenCalled();
    active = true;
    const copy = event(key('c', { ctrl: true }), { tagName: 'INPUT', isContentEditable: false });
    calls[0].fn(copy);
    expect(copy.preventDefault).not.toHaveBeenCalled();
    detach();
    expect(calls).toHaveLength(0);
  });
});

describe('enterEditorFullscreen / exitEditorFullscreen', () => {
  function fakeDoc() {
    const doc = {
      fullscreenElement: null as unknown,
      documentElement: {
        requestFullscreen: vi.fn(async () => {
          doc.fullscreenElement = doc.documentElement;
        }),
      },
      exitFullscreen: vi.fn(async () => {
        doc.fullscreenElement = null;
      }),
    };
    return doc;
  }

  it('支持键盘锁定（Chrome / Edge）：全屏后锁定全部按键', async () => {
    const doc = fakeDoc();
    const keyboard = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    const r = await enterEditorFullscreen(doc as unknown as Document, { keyboard });
    expect(doc.documentElement.requestFullscreen).toHaveBeenCalledWith({ navigationUI: 'hide' });
    expect(keyboard.lock).toHaveBeenCalledWith();
    expect(r).toEqual({ keyboardLocked: true });
    await exitEditorFullscreen(doc as unknown as Document, { keyboard });
    expect(keyboard.unlock).toHaveBeenCalled();
    expect(doc.exitFullscreen).toHaveBeenCalled();
  });

  it('不支持键盘锁定（Firefox / Safari）或锁定失败 → 照常全屏，报告未锁定', async () => {
    expect(await enterEditorFullscreen(fakeDoc() as unknown as Document, {})).toEqual({ keyboardLocked: false });
    const failing = { lock: vi.fn(async () => Promise.reject(new Error('no'))), unlock: vi.fn() };
    expect(await enterEditorFullscreen(fakeDoc() as unknown as Document, { keyboard: failing })).toEqual({ keyboardLocked: false });
  });

  it('已不在全屏时退出 → 只解锁，不调用 exitFullscreen', async () => {
    const doc = fakeDoc();
    const keyboard = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    await exitEditorFullscreen(doc as unknown as Document, { keyboard });
    expect(keyboard.unlock).toHaveBeenCalled();
    expect(doc.exitFullscreen).not.toHaveBeenCalled();
  });

  it('电脑默认调用保留原顺序，不新增全屏元素检查或取消结果', async () => {
    const doc = fakeDoc();
    doc.documentElement.requestFullscreen.mockImplementationOnce(async () => {});
    const keyboard = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    expect(await enterEditorFullscreen(doc as unknown as Document, { keyboard })).toEqual({ keyboardLocked: true });
    expect(keyboard.lock).toHaveBeenCalledOnce();
    expect(keyboard.unlock).not.toHaveBeenCalled();
  });

  it('电脑默认调用不采用移动端在途取消逻辑', async () => {
    const doc = fakeDoc();
    let resolve!: () => void;
    const pending = new Promise<void>((res) => { resolve = res; });
    doc.documentElement.requestFullscreen.mockImplementationOnce(async () => { await pending; doc.fullscreenElement = doc.documentElement; });
    const keyboard = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    const entering = enterEditorFullscreen(doc as unknown as Document, { keyboard });
    await exitEditorFullscreen(doc as unknown as Document, { keyboard });
    resolve();
    expect(await entering).toEqual({ keyboardLocked: true });
    expect(doc.exitFullscreen).not.toHaveBeenCalled();
  });
});

describe('全屏进入的异步取消与实例归属', () => {
  // Cancellation belongs to the touch-device path; the desktop two-argument API stays original.
  const enterEditorFullscreen = (doc: Document, nav: Parameters<typeof enterFullscreen>[1], options = {}) => enterFullscreen(doc, nav, options);
  function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }
  function fixture() {
    const doc = {
      fullscreenElement: null as unknown,
      documentElement: { requestFullscreen: vi.fn(async () => { doc.fullscreenElement = doc.documentElement; }) },
      exitFullscreen: vi.fn(async () => { doc.fullscreenElement = null; }),
    };
    const keyboard = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    return { doc, asDoc: doc as unknown as Document, keyboard, nav: { keyboard } };
  }
  const tick = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

  it('已取消的实例不发出请求，也不改变其他实例的全屏', async () => {
    const f = fixture();
    const controller = new AbortController(); controller.abort();
    expect(await enterEditorFullscreen(f.asDoc, f.nav, { signal: controller.signal })).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
    expect(f.doc.exitFullscreen).not.toHaveBeenCalled();
    expect(f.keyboard.unlock).not.toHaveBeenCalled();
  });

  it('离开编辑器时请求尚未完成，迟到成功会退出，不会锁键盘', async () => {
    const f = fixture(); const request = deferred(); const controller = new AbortController();
    f.doc.documentElement.requestFullscreen.mockImplementationOnce(async () => { await request.promise; f.doc.fullscreenElement = f.doc.documentElement; });
    const entering = enterEditorFullscreen(f.asDoc, f.nav, { signal: controller.signal });
    controller.abort();
    expect(f.doc.exitFullscreen).not.toHaveBeenCalled();
    request.resolve();
    expect(await entering).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.doc.fullscreenElement).toBeNull();
    expect(f.doc.exitFullscreen).toHaveBeenCalledOnce();
    expect(f.keyboard.lock).not.toHaveBeenCalled();
  });

  it('取消后的迟到拒绝不报错；真实未取消的拒绝仍交给调用方', async () => {
    const f = fixture(); const request = deferred(); const controller = new AbortController();
    f.doc.documentElement.requestFullscreen.mockImplementationOnce(() => request.promise);
    const entering = enterEditorFullscreen(f.asDoc, f.nav, { signal: controller.signal });
    controller.abort(); request.reject(new Error('permission denied'));
    expect(await entering).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.keyboard.lock).not.toHaveBeenCalled();
    const denied = new Error('denied');
    f.doc.documentElement.requestFullscreen.mockRejectedValueOnce(denied);
    await expect(enterEditorFullscreen(f.asDoc, f.nav)).rejects.toBe(denied);
  });

  it('移动调用显式options没有signal时，退出也取消尚未完成的进入', async () => {
    const f = fixture(); const request = deferred();
    f.doc.documentElement.requestFullscreen.mockImplementationOnce(async () => { await request.promise; f.doc.fullscreenElement = f.doc.documentElement; });
    const entering = enterEditorFullscreen(f.asDoc, f.nav);
    await exitEditorFullscreen(f.asDoc, f.nav);
    request.resolve();
    expect(await entering).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.doc.fullscreenElement).toBeNull();
    expect(f.keyboard.lock).not.toHaveBeenCalled();
  });

  it('取消pending键盘锁会立即退出，迟到锁定后再次释放', async () => {
    const f = fixture(); const lock = deferred(); const controller = new AbortController();
    f.keyboard.lock.mockImplementationOnce(() => lock.promise);
    const entering = enterEditorFullscreen(f.asDoc, f.nav, { signal: controller.signal });
    await tick(); expect(f.keyboard.lock).toHaveBeenCalledOnce();
    controller.abort(); await tick();
    expect(f.doc.fullscreenElement).toBeNull();
    expect(f.doc.exitFullscreen).toHaveBeenCalledOnce();
    const unlocksBeforeLock = f.keyboard.unlock.mock.calls.length;
    lock.resolve();
    expect(await entering).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.keyboard.unlock.mock.calls.length).toBeGreaterThan(unlocksBeforeLock);
    expect(f.doc.exitFullscreen).toHaveBeenCalledOnce();
  });

  it('浏览器在pending键盘锁期间退出，不再报告全屏成功', async () => {
    const f = fixture(); const lock = deferred();
    f.keyboard.lock.mockImplementationOnce(() => lock.promise);
    const entering = enterEditorFullscreen(f.asDoc, f.nav);
    await tick(); f.doc.fullscreenElement = null; lock.resolve();
    expect(await entering).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.keyboard.unlock).toHaveBeenCalledOnce();
    expect(f.doc.exitFullscreen).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)('旧请求迟到%s不会退出或解锁后来进入的编辑器', async (settlement) => {
    const f = fixture(); const old = deferred(); const controller = new AbortController();
    f.doc.documentElement.requestFullscreen.mockImplementationOnce(async () => { await old.promise; f.doc.fullscreenElement = f.doc.documentElement; });
    const previous = enterEditorFullscreen(f.asDoc, f.nav, { signal: controller.signal });
    controller.abort();
    expect(await enterEditorFullscreen(f.asDoc, f.nav)).toEqual({ keyboardLocked: true });
    if (settlement === 'resolve') old.resolve(); else old.reject(new Error('old cancelled'));
    expect(await previous).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.doc.fullscreenElement).toBe(f.doc.documentElement);
    expect(f.doc.exitFullscreen).not.toHaveBeenCalled();
    expect(f.keyboard.unlock).not.toHaveBeenCalled();
    expect(f.keyboard.lock).toHaveBeenCalledOnce();
  });

  it('旧键盘锁迟到完成也不能解锁新实例', async () => {
    const f = fixture(); const oldLock = deferred();
    f.keyboard.lock.mockImplementationOnce(() => oldLock.promise);
    const previous = enterEditorFullscreen(f.asDoc, f.nav);
    await tick();
    expect(await enterEditorFullscreen(f.asDoc, f.nav)).toEqual({ keyboardLocked: true });
    oldLock.resolve();
    expect(await previous).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.keyboard.unlock).not.toHaveBeenCalled();
    expect(f.doc.exitFullscreen).not.toHaveBeenCalled();
  });

  it('新进入等旧退出完成，避免旧退出的异步完成关闭新全屏', async () => {
    const f = fixture(); const oldLock = deferred(); const exiting = deferred(); const controller = new AbortController();
    f.keyboard.lock.mockImplementationOnce(() => oldLock.promise);
    f.doc.exitFullscreen.mockImplementationOnce(async () => { await exiting.promise; f.doc.fullscreenElement = null; });
    const previous = enterEditorFullscreen(f.asDoc, f.nav, { signal: controller.signal });
    await tick(); controller.abort();
    const current = enterEditorFullscreen(f.asDoc, f.nav);
    await tick(); expect(f.doc.documentElement.requestFullscreen).toHaveBeenCalledOnce();
    exiting.resolve();
    expect(await current).toEqual({ keyboardLocked: true });
    oldLock.resolve();
    expect(await previous).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.doc.fullscreenElement).toBe(f.doc.documentElement);
    expect(f.doc.exitFullscreen).toHaveBeenCalledOnce();
  });

  it('等待旧退出的新请求也可取消，不会迟到再次全屏', async () => {
    const f = fixture(); const exiting = deferred();
    await enterEditorFullscreen(f.asDoc, f.nav);
    f.doc.exitFullscreen.mockImplementationOnce(async () => { await exiting.promise; f.doc.fullscreenElement = null; });
    const oldExit = exitEditorFullscreen(f.asDoc, f.nav);
    const controller = new AbortController();
    const entering = enterEditorFullscreen(f.asDoc, f.nav, { signal: controller.signal });
    controller.abort(); exiting.resolve(); await oldExit;
    expect(await entering).toEqual({ keyboardLocked: false, cancelled: true });
    expect(f.doc.documentElement.requestFullscreen).toHaveBeenCalledOnce();
    expect(f.doc.fullscreenElement).toBeNull();
  });
});
