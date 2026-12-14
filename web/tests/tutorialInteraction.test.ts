import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effectCursor: 0,
  effectDeps: [] as (readonly unknown[] | undefined)[],
  effects: [] as { index: number; effect: () => void | (() => void); deps?: readonly unknown[] }[],
  callbackCursor: 0,
  callbacks: [] as { value: unknown; deps: readonly unknown[] }[],
}));
const device = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => device.enabled }));
vi.mock('react', async original => {
  const sameDeps = (previous: readonly unknown[] | undefined, next: readonly unknown[] | undefined) =>
    previous !== undefined && next !== undefined && previous.length === next.length && next.every((value, index) => Object.is(value, previous[index]));
  const registerEffect = (effect: () => void | (() => void), deps?: readonly unknown[]) => {
    const index = hooks.effectCursor++;
    if (!sameDeps(hooks.effectDeps[index], deps)) hooks.effects.push({ index, effect, deps });
  };
  return {
    ...await original<typeof import('react')>(),
    useState: (initial: unknown) => {
      const index = hooks.cursor++; if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks.values[index], (next: unknown) => { hooks.values[index] = typeof next === 'function' ? next(hooks.values[index]) : next; }];
    },
    useRef: (initial: unknown) => {
      const index = hooks.cursor++; if (!(index in hooks.values)) hooks.values[index] = { current: initial };
      return hooks.values[index];
    },
    useCallback: (callback: unknown, deps: readonly unknown[]) => {
      const index = hooks.callbackCursor++;
      if (!sameDeps(hooks.callbacks[index]?.deps, deps)) hooks.callbacks[index] = { value: callback, deps };
      return hooks.callbacks[index].value;
    },
    useEffect: registerEffect,
    useLayoutEffect: registerEffect,
  };
});
import Tutorial from '@/components/tutorial/Tutorial';
import { TUTORIAL_DEMO_EVENT, TUTORIAL_FOCUS_EVENT, TUTORIAL_STEPS, type TutorialDemoDetail, type TutorialFocusDetail, type TutorialStep } from '@/lib/tutorial';

type Listener = EventListenerOrEventListenerObject;
class FakeWindow {
  innerWidth = 1000; innerHeight = 700;
  listeners = new Map<string, { fn: Listener; capture: boolean }[]>();
  setTimeout(fn: () => void, ms: number) { return globalThis.setTimeout(fn, ms); }
  clearTimeout(id: ReturnType<typeof setTimeout>) { globalThis.clearTimeout(id); }
  addEventListener(type: string, fn: Listener, opts?: boolean | AddEventListenerOptions) {
    const records = this.listeners.get(type) ?? [];
    records.push({ fn, capture: typeof opts === 'boolean' ? opts : Boolean(opts?.capture) }); this.listeners.set(type, records);
  }
  removeEventListener(type: string, fn: Listener) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l.fn !== fn)); }
  dispatch(type: string, properties: Record<string, unknown> = {}) {
    let stopped = false;
    const event = new Event(type, { cancelable: true });
    Object.entries(properties).forEach(([key, value]) => Object.defineProperty(event, key, { value }));
    event.stopImmediatePropagation = () => { stopped = true; };
    const listeners = [...(this.listeners.get(type) ?? [])].sort((a, b) => Number(b.capture) - Number(a.capture));
    for (const { fn } of listeners) {
      if (stopped) break;
      if (typeof fn === 'function') fn(event); else fn.handleEvent(event);
    }
    return event;
  }
  dispatchEvent(event: Event) {
    this.dispatch(event.type, 'detail' in event ? { detail: event.detail } : {});
    return true;
  }
}
let active: FakeElement | null;
class FakeElement {
  tagName = 'DIV'; isContentEditable = false;
  offsetHeight = 170;
  focus = vi.fn(() => { active = this; }); // eslint-disable-line @typescript-eslint/no-this-alias -- 模拟DOM焦点身份。
  contains(value: unknown) { return value === this || buttons.includes(value as FakeElement); }
  querySelectorAll() { return buttons; }
  closest(selector: string) { return selector === 'button' && this.tagName === 'BUTTON' ? this : null; }
  getAttributeNames() { return []; }
  getBoundingClientRect() { return { top: 50, left: 50, width: 50, height: 50 }; }
  scrollIntoView() {}
}
class FakeInput extends FakeElement { tagName = 'INPUT'; }
let target: FakeWindow;
let card: FakeElement;
let previous: FakeInput;
let buttons: FakeElement[];
const cleanups = new Map<number, () => void>();
const done = vi.fn();

function visit(node: ReactNode, fn: (element: ReactElement<Record<string, unknown>>) => void) {
  if (Array.isArray(node)) { node.forEach(child => visit(child, fn)); return; }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const el = node as ReactElement<Record<string, unknown>>;
  fn(el); visit(el.props.children as ReactNode, fn);
}
function mount(steps: TutorialStep[] = [{ target: null, title: '第一步', desc: '说明' }, { target: null, title: '第二步', desc: '说明' }]) {
  hooks.cursor = 0; hooks.effectCursor = 0; hooks.callbackCursor = 0;
  const node = Tutorial({ steps, onDone: done });
  visit(node, el => {
    if (el.props.ref && String(el.props.className).includes('rounded-xl')) (el.props.ref as { current: FakeElement }).current = card;
  });
  for (const { index, effect, deps } of hooks.effects.splice(0)) {
    cleanups.get(index)?.(); cleanups.delete(index);
    hooks.effectDeps[index] = deps;
    const cleanup = effect(); if (typeof cleanup === 'function') cleanups.set(index, cleanup);
  }
  return node;
}
function find(node: ReactNode, predicate: (element: ReactElement<Record<string, unknown>>) => boolean) {
  let found: ReactElement<Record<string, unknown>> | undefined;
  visit(node, element => { if (!found && predicate(element)) found = element; });
  if (!found) throw new Error('未找到引导测试目标');
  return found;
}
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
  return '';
}
function findButton(node: ReactNode, text: string) {
  return find(node, element => element.type === 'button' && textOf(element.props.children as ReactNode) === text);
}
/** 模拟 React 的目标按钮处理后沿祖先冒泡到整屏引导；图标点击保留真实 closest(button) 语义。 */
function click(node: ReturnType<typeof Tutorial>, element = node, targetElement?: FakeElement) {
  if (!node || !element) throw new Error('引导尚未挂载');
  const event = new Event('click', { bubbles: true, cancelable: true });
  const buttonTarget = Object.assign(new FakeElement(), { tagName: 'BUTTON' });
  const eventTarget = targetElement ?? (element.type === 'button' ? buttonTarget : new FakeElement());
  Object.defineProperty(event, 'target', { value: eventTarget });
  const call = (el: ReactElement<Record<string, unknown>>) => (el.props.onClick as ((event: Event) => void) | undefined)?.(event);
  if (element !== node && !element.props.disabled) call(element);
  if (!event.cancelBubble) call(node);
  return event;
}
const cleanup = () => { for (const fn of cleanups.values()) fn(); cleanups.clear(); };
beforeEach(() => {
  device.enabled = true;
  cleanup(); vi.clearAllMocks(); vi.useFakeTimers(); hooks.cursor = 0; hooks.values = []; hooks.effects = []; hooks.effectDeps = []; hooks.callbacks = [];
  target = new FakeWindow(); card = new FakeElement(); previous = new FakeInput(); buttons = Array.from({ length: 4 }, () => Object.assign(new FakeElement(), { tagName: 'BUTTON' })); active = previous;
  vi.stubGlobal('window', target);
  const documentTarget = new EventTarget();
  vi.stubGlobal('document', Object.assign(documentTarget, { contains: () => true, querySelector: () => null, get activeElement() { return active; } }));
  // Object.assign 会读取getter；重新定义以跟随focus。
  Object.defineProperty(document, 'activeElement', { get: () => active });
  vi.stubGlobal('HTMLElement', FakeElement); vi.stubGlobal('HTMLInputElement', FakeInput);
  vi.stubGlobal('HTMLTextAreaElement', class extends FakeElement {}); vi.stubGlobal('HTMLSelectElement', class extends FakeElement {});
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1)); vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('点击任意位置继续引导', () => {
  const steps: TutorialStep[] = [
    { target: null, title: '第一步', desc: '第一段说明', change: { from: 'Ctrl', to: 'Alt' } },
    { target: null, title: '第二步', desc: '第二段说明' },
    { target: null, title: '第三步', desc: '第三段说明' },
  ];

  it.each(['遮罩', '标题', '说明', '进度', '键帽'] as const)('%s点击只进入紧邻下一步并隔离底层点击', area => {
    const node = mount(steps);
    const element = area === '遮罩' ? node : find(node, el =>
      area === '标题' ? el.type === 'h3' : area === '说明' ? el.type === 'p'
        : area === '进度' ? el.props['data-testid'] === 'tutorial-progress' : el.type === 'kbd');
    const event = click(node, element);
    expect(event.defaultPrevented).toBe(true);
    expect(event.cancelBubble).toBe(true);
    expect(hooks.values[0]).toBe(1);
    const next = mount(steps);
    expect(textOf(find(next, el => el.type === 'h3').props.children as ReactNode)).toBe('第二步');
    expect(find(next, el => el.props['data-testid'] === 'tutorial-progress').props['aria-label']).toBe('第 2 步，共 3 步');
    expect(done).not.toHaveBeenCalled();
  });

  it('下一步按钮及内部图标仍每次只前进一步', () => {
    let node = mount(steps);
    click(node, findButton(node, '下一步'));
    expect(hooks.values[0]).toBe(1);
    node = mount(steps);
    const icon = Object.assign(new FakeElement(), { tagName: 'svg', closest: () => buttons[0] });
    click(node, findButton(node, '下一步'), icon);
    expect(hooks.values[0]).toBe(2);
    expect(done).not.toHaveBeenCalled();
  });

  it('上一步按钮及图标保持后退，第一步禁用按钮不变成前进', () => {
    let node = mount(steps);
    click(node, findButton(node, '上一步'));
    expect(hooks.values[0]).toBe(0);
    click(node);
    node = mount(steps);
    const icon = Object.assign(new FakeElement(), { tagName: 'svg', closest: () => buttons[0] });
    click(node, findButton(node, '上一步'), icon);
    expect(hooks.values[0]).toBe(0);
    expect(done).not.toHaveBeenCalled();
  });

  it.each(['跳过', '关闭'] as const)('%s按钮图标不额外前进，关闭期间任何点击都不改变结束结果', action => {
    const node = mount(steps);
    const button = action === '跳过' ? findButton(node, '跳过') : find(node, el => el.type === 'button' && el.props.title === '跳过教程（Esc）');
    const icon = Object.assign(new FakeElement(), { tagName: 'svg', closest: () => buttons[0] });
    click(node, button, icon);
    expect(hooks.values[0]).toBe(0);
    click(node);
    click(node, findButton(node, '下一步'));
    target.dispatch('keydown', { key: 'Enter', repeat: false });
    expect(hooks.values[0]).toBe(0);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(320);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([false, true])('电脑与触屏模式都可连续点击，末步点击完成且淡出只结束一次（适配＝%s）', enabled => {
    device.enabled = enabled;
    let node = mount(steps);
    click(node);
    node = mount(steps);
    click(node);
    node = mount(steps);
    expect(textOf(find(node, el => el.props['data-testid'] === 'tutorial-click-hint').props.children as ReactNode)).toBe('点击任意位置完成');
    expect(findButton(node, '完成')).toBeDefined();
    click(node);
    click(node);
    click(node, findButton(node, '完成'));
    click(node, findButton(node, '跳过'));
    target.dispatch('keydown', { key: 'Escape', repeat: false });
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(320);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each(['library', 'profile', 'editor'] as const)('共享%s教程全部真实步骤可通过点击完成，演示只在当前步骤出现', page => {
    const pageSteps = TUTORIAL_STEPS[page];
    Object.assign(document, { querySelector: (selector: string) => selector.includes('data-tour') ? new FakeElement() : null });
    const demos: TutorialDemoDetail[] = [];
    target.addEventListener(TUTORIAL_DEMO_EVENT, event => demos.push((event as CustomEvent<TutorialDemoDetail>).detail));
    let node = mount(pageSteps);
    for (let index = 0; index < pageSteps.length; index++) {
      expect(textOf(find(node, el => el.type === 'h3').props.children as ReactNode)).toBe(pageSteps[index].title);
      expect(demos.at(-1)?.demo).toBe(pageSteps[index].demo ?? null);
      click(node);
      node = mount(pageSteps);
      expect(done).not.toHaveBeenCalled();
    }
    expect(demos.at(-1)).toEqual({ demo: null, panels: [] });
    vi.advanceTimersByTime(320);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    cleanup();
    expect(demos.at(-1)).toEqual({ demo: null, panels: [] });
  });
});

describe('引导输入隔离与卸载清理', () => {
  it('电脑窄窗口保持原卡片、按钮及滚轮行为，不通知切换布局面板', () => {
    device.enabled = false;
    target.innerWidth = 320;
    target.innerHeight = 390;
    const focus = vi.fn();
    target.addEventListener(TUTORIAL_FOCUS_EVENT, focus);
    Object.assign(document, { querySelector: vi.fn(() => new FakeElement()) });
    const node = mount([{ target: '[data-tour="editor-library"]', title: '素材', desc: '说明' }]);
    expect(focus).not.toHaveBeenCalled();
    visit(node, element => {
      if (element.props.ref && String(element.props.className).includes('rounded-xl')) {
        expect((element.props.style as { maxHeight?: number }).maxHeight).toBeUndefined();
        expect(String(element.props.className)).not.toContain('overflow-hidden');
      }
      if (element.type === 'button') expect(String(element.props.className)).not.toContain('min-h-11');
      if (element.type === 'p') expect(element.props['data-tutorial-scroll']).toBeUndefined();
    });
    const description = Object.assign(new FakeElement(), { closest: () => description });
    const oldContains = card.contains.bind(card);
    card.contains = value => value === description || oldContains(value);
    expect(target.dispatch('wheel', { target: description, deltaY: 100 }).defaultPrevented).toBe(true);
  });

  it('dialog具有active与wheel标记，焦点进入卡片并循环Tab，退出恢复原焦点', () => {
    const node = mount();
    expect(node.props['data-tutorial-active']).toBe('true'); expect(node.props['data-wheel-scroll']).toBeDefined();
    expect(active).toBe(card);
    target.dispatch('keydown', { key: 'Tab', shiftKey: false }); expect(active).toBe(buttons[0]);
    active = buttons.at(-1)!; target.dispatch('keydown', { key: 'Tab', shiftKey: false }); expect(active).toBe(buttons[0]);
    target.dispatch('keydown', { key: 'Tab', shiftKey: true }); expect(active).toBe(buttons.at(-1));
    cleanup(); expect(active).toBe(previous);
  });

  it('演示步：进入时通知页面调出演示，等页面渲染后再量位；卸载时收起', () => {
    const demos: (string | null)[] = [];
    const panels: string[][] = [];
    target.addEventListener(TUTORIAL_DEMO_EVENT, ((e: CustomEvent<TutorialDemoDetail>) => { demos.push(e.detail.demo); panels.push(e.detail.panels); }) as EventListener);
    const query = vi.fn((selector: string) => (selector ? null : null));
    const asked = () => query.mock.calls.filter(([sel]) => sel.includes('editor-quick-timing')).length;
    Object.assign(document, { querySelector: query });
    mount([{ target: '[data-tour="editor-quick-timing"]', title: '快速加线', desc: '说明', demo: 'quick-timing' }]);
    expect(demos).toEqual(['quick-timing']);
    expect(asked()).toBe(0);
    vi.advanceTimersByTime(250);
    expect(asked()).toBeGreaterThan(0);
    cleanup();
    expect(demos.at(-1)).toBeNull();
    expect(panels.at(-1)).toEqual([]);
  });

  it('目标在关着的编辑器卡片里：进入这一步就通知页面临时打开该卡片', () => {
    const got: string[][] = [];
    target.addEventListener(TUTORIAL_DEMO_EVENT, ((e: CustomEvent<TutorialDemoDetail>) => got.push(e.detail.panels)) as EventListener);
    mount([{ target: '[data-tour="editor-additions"]', title: 'Alt', desc: '说明' }]);
    expect(got[0]).toEqual(['hitsound']);
  });

  it('keydown／keyup在capture拦截，同window编辑快捷键即使先注册也不会收到，重复键不连跳', () => {
    const editor = vi.fn(); target.addEventListener('keydown', editor); target.addEventListener('keyup', editor);
    mount();
    const right = target.dispatch('keydown', { key: 'ArrowRight', repeat: false });
    expect(right.defaultPrevented).toBe(true); expect(hooks.values[0]).toBe(1);
    target.dispatch('keydown', { key: 'ArrowRight', repeat: true });
    target.dispatch('keydown', { key: 'w', repeat: false }); target.dispatch('keyup', { key: 'w' });
    expect(editor).not.toHaveBeenCalled(); expect(done).not.toHaveBeenCalled();
  });

  it('在遮罩滚轮不seek背景，关闭动画仍隔离，卸载清掉延迟回调及监听', () => {
    const seek = vi.fn(); target.addEventListener('wheel', seek);
    mount(); expect(target.dispatch('wheel', { deltaY: 100 }).defaultPrevented).toBe(true); expect(seek).not.toHaveBeenCalled();
    target.dispatch('keydown', { key: 'Escape', repeat: false });
    expect(target.dispatch('wheel', { deltaY: 100 }).defaultPrevented).toBe(true);
    cleanup(); vi.advanceTimersByTime(400); expect(done).not.toHaveBeenCalled();
    target.dispatch('wheel', { deltaY: 100 }); expect(seek).toHaveBeenCalledOnce();
  });

  it('正常跳过延迟结束只回调一次，fullscreenchange恢复卡片焦点', () => {
    mount(); active = previous; document.dispatchEvent(new Event('fullscreenchange')); expect(active).toBe(card);
    target.dispatch('keydown', { key: 'Escape', repeat: false }); target.dispatch('keydown', { key: 'Escape', repeat: false });
    vi.advanceTimersByTime(320); expect(done).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('定位前通知响应式页面切换目标面板，异步出现后不跳过步骤', () => {
    const selector = '[data-tour="editor-library"]';
    const focuses: string[][] = [];
    let visible = false;
    Object.assign(document, { querySelector: vi.fn(() => visible ? new FakeElement() : null) });
    target.addEventListener(TUTORIAL_FOCUS_EVENT, event => {
      focuses.push((event as CustomEvent<TutorialFocusDetail>).detail.targets);
      setTimeout(() => { visible = true; }, 100);
    });
    mount([{ target: selector, title: '素材', desc: '说明' }]);
    expect(focuses).toEqual([[selector]]);
    vi.advanceTimersByTime(400);
    expect(focuses).toEqual([[selector], [selector]]);
    expect(hooks.values[0]).toBe(0);
    expect(done).not.toHaveBeenCalled();
  });

  it('多目标步骤按原顺序发送，响应式呈现能确定主面板', () => {
    const selectors = ['[data-tour="editor-hitsounds"]', '[data-tour="editor-samplefiles"]'];
    const focus = vi.fn();
    Object.assign(document, { querySelector: vi.fn(() => new FakeElement()) });
    target.addEventListener(TUTORIAL_FOCUS_EVENT, event => focus((event as CustomEvent<TutorialFocusDetail>).detail.targets));
    mount([{ target: selectors, title: '音效与样本', desc: '说明' }]);
    expect(focus).toHaveBeenCalledWith(selectors);
    expect(done).not.toHaveBeenCalled();
  });

  it('滚动等待期间换了响应式槽位，量取新的目标而不是已卸载的旧DOM', () => {
    const selector = '[data-tour="editor-library"]';
    const oldTarget = new FakeElement();
    oldTarget.getBoundingClientRect = () => ({ top: 50, left: 0, width: 1000, height: 100 });
    const newTarget = new FakeElement();
    let currentTarget = oldTarget;
    Object.assign(document, { querySelector: (value: string) => value === selector ? currentTarget : null, contains: (value: unknown) => value === currentTarget });
    mount([{ target: selector, title: '素材', desc: '说明' }]);
    currentTarget = newTarget;
    vi.advanceTimersByTime(380);
    expect(hooks.values[2]).toEqual({ top: 42, left: 42, width: 66, height: 66 });
    expect(done).not.toHaveBeenCalled();
  });

  it('小屏卡片最大高度受视口限制，说明滚动仍不把滚轮传给背景', () => {
    target.innerWidth = 320;
    target.innerHeight = 390;
    const node = mount();
    let cardStyle: { width: number; maxHeight: number; top: number; left: number } | undefined;
    let scrollableDescription = false;
    visit(node, element => {
      if (element.props.ref && String(element.props.className).includes('rounded-xl')) cardStyle = element.props.style as typeof cardStyle;
      if (element.props['data-tutorial-scroll'] !== undefined) scrollableDescription = String(element.props.className).includes('overflow-y-auto');
    });
    expect(cardStyle!.width).toBe(296);
    expect(cardStyle!.maxHeight).toBe(366);
    expect(cardStyle!.left).toBeGreaterThanOrEqual(12);
    expect(cardStyle!.left + cardStyle!.width).toBeLessThanOrEqual(308);
    expect(scrollableDescription).toBe(true);
    const description = Object.assign(new FakeElement(), { closest: () => description });
    const oldContains = card.contains.bind(card);
    card.contains = value => value === description || oldContains(value);
    const editor = vi.fn(); target.addEventListener('wheel', editor);
    expect(target.dispatch('wheel', { target: description, deltaY: 100 }).defaultPrevented).toBe(false);
    expect(editor).not.toHaveBeenCalled();
  });
});
