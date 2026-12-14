import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HelpButton from '@/components/HelpButton';
import { EditorHelpDialog } from '@/editor/EditorHelpDialog';

const harness = vi.hoisted(() => ({
  adaptDevice: false,
  view: 'library', osuId: 42 as number | null,
  refs: [] as { current: unknown }[], effects: [] as (() => void | (() => void))[],
  updates: [] as unknown[],
  resetTutorial: vi.fn(),
}));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => harness.adaptDevice }));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => [typeof initial === 'boolean' ? true : initial, (value: unknown) => harness.updates.push(value)],
  useRef: (initial: unknown) => {
    const ref = { current: initial };
    harness.refs.push(ref);
    return ref;
  },
  useEffect: (effect: () => void | (() => void)) => { harness.effects.push(effect); },
}));
vi.mock('@/store', () => ({ useStore: (selector: (state: unknown) => unknown) => selector({
  view: harness.view, user: harness.osuId === null ? null : { osu_id: harness.osuId },
}) }));
vi.mock('@/lib/tutorial', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tutorial')>(), resetTutorial: harness.resetTutorial,
}));

function expand(root: ReactElement): ReactElement {
  while (typeof root.type === 'function') root = (root.type as (props: unknown) => ReactElement)(root.props);
  return root;
}
function flatten(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...flatten(element.props.children as ReactNode)];
}
function text(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (node && typeof node === 'object' && 'props' in node) return text(node.props.children as ReactNode);
  return '';
}
function editor(onRestartTutorial?: () => void, presence: 'open' | 'closed' = 'open') {
  return expand(EditorHelpDialog({ onClose: vi.fn(), presence, onRestartTutorial }));
}

beforeEach(() => {
  harness.adaptDevice = false;
  harness.view = 'library'; harness.osuId = 42; harness.refs = []; harness.effects = [];
  harness.updates = [];
  harness.resetTutorial.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('帮助统一窗口', () => {
  it('电脑保持原帮助按钮叠层，只有触控设备适配按钮与窗口关系', () => {
    const desktop = flatten(HelpButton()).find(e => e.props['aria-label'] === '本页使用方法');
    expect(desktop?.props.className).toContain('z-80');
    harness.adaptDevice = true;
    const touch = flatten(HelpButton()).find(e => e.props['aria-label'] === '本页使用方法');
    expect(touch?.props.className).toContain('z-40');
  });

  it('编辑器重看引导只在传入回调时提供，点击关闭帮助再重启', () => {
    const onClose = vi.fn();
    const onRestartTutorial = vi.fn();
    const root = expand(EditorHelpDialog({ onClose, onRestartTutorial }));
    const restart = flatten(root).find((e) => e.props['data-testid'] === 'help-restart');
    expect(restart).toBeDefined();
    expect(text(restart)).toContain('重看引导');
    (restart!.props.onClick as () => void)();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRestartTutorial).toHaveBeenCalledTimes(1);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onRestartTutorial.mock.invocationCallOrder[0]);
    expect(flatten(editor()).some((e) => e.props['data-testid'] === 'help-restart')).toBe(false);
  });

  it('主页与社区都使用编辑器的深色分组、目录和知道了按钮，保留本页重看教程', () => {
    for (const view of ['library']) {
      harness.view = view;
      const html = renderToStaticMarkup(HelpButton());
      expect(html).toContain('bg-[#151322]');
      expect(html).toContain('aria-label="帮助目录"');
      expect(html).toContain('bg-[#0f0e1a]');
      expect(html).toContain('知道了');
      expect(html).toContain('重新看一遍本页教程');
      if (view === 'library') {
        expect(html).toContain('官方音效库始终置顶');
        expect(html).toContain('用户 → 分类');
        expect(html).not.toContain('音效库 → 分类');
      }
    }
  });

  it('闭合Presence保留出场结构但不监听Esc；打开时Esc在捕获阶段关闭', () => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    vi.stubGlobal('window', { addEventListener, removeEventListener });
    const closed = editor(undefined, 'closed');
    expect(flatten(closed).find((e) => e.props['data-testid'] === 'help-dialog')?.props['data-help-dialog-active']).toBeUndefined();
    harness.effects.splice(0).forEach((effect) => effect());
    expect(addEventListener).not.toHaveBeenCalled();
    const onClose = vi.fn();
    const root = expand(EditorHelpDialog({ onClose, presence: 'open' }));
    const effects = harness.effects.splice(0);
    const cleanups = effects.map((effect) => effect());
    const call = addEventListener.mock.calls.find(([event]) => event === 'keydown')!;
    expect(call[2]).toBe(true);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    call[1]({ key: 'Escape', preventDefault, stopPropagation });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(flatten(root).find((e) => e.props['data-testid'] === 'help-dialog')?.props['data-state']).toBe('open');
    expect(flatten(root).find((e) => e.props['data-testid'] === 'help-dialog')?.props['data-help-dialog-active']).toBe('true');
    for (const key of ['w', 'Delete', ' ', 'z']) {
      const stopPropagation = vi.fn();
      call[1]({ key, stopPropagation });
      expect(stopPropagation).toHaveBeenCalledTimes(1);
    }
    cleanups.forEach((cleanup) => cleanup?.());
    expect(removeEventListener).toHaveBeenCalledWith('keydown', call[1], true);
  });

  it('初始聚焦、Tab圈定并恢复关闭前焦点；新引导已聚焦时不抢焦点', () => {
    const addEventListener = vi.fn();
    vi.stubGlobal('window', { addEventListener, removeEventListener: vi.fn() });
    const original = { focus: vi.fn() };
    let activeElement: unknown = original;
    const button = () => {
      const element = { focus: vi.fn(), getClientRects: () => [1] };
      element.focus.mockImplementation(() => { activeElement = element; });
      return element;
    };
    const first = button();
    const last = button();
    vi.stubGlobal('document', { get activeElement() { return activeElement; } });
    editor();
    harness.refs[0].current = {
      getAttribute: () => 'true',
      querySelector: () => first, querySelectorAll: () => [first, last],
      contains: (element: unknown) => element === first || element === last,
    };
    const effects = harness.effects.splice(0);
    const cleanups = effects.map((effect) => effect());
    expect(first.focus).toHaveBeenCalledTimes(1);
    const onKey = addEventListener.mock.calls.find(([event]) => event === 'keydown')![1];
    activeElement = last;
    const preventDefault = vi.fn();
    onKey({ key: 'Tab', shiftKey: false, stopPropagation() {}, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(activeElement).toBe(first);
    onKey({ key: 'Tab', shiftKey: true, stopPropagation() {}, preventDefault });
    expect(activeElement).toBe(last);
    cleanups.forEach((cleanup) => cleanup?.());
    expect(original.focus).toHaveBeenCalledTimes(1);

    original.focus.mockClear();
    activeElement = original;
    const nextCleanups = effects.map((effect) => effect());
    activeElement = { tutorial: true };
    nextCleanups.forEach((cleanup) => cleanup?.());
    expect(original.focus).not.toHaveBeenCalled();
  });

  it('新引导在layout阶段聚焦时，已退场帮助的旧监听器立即失效', () => {
    const addEventListener = vi.fn();
    vi.stubGlobal('window', { addEventListener, removeEventListener: vi.fn() });
    const original = { focus: vi.fn() };
    let activeElement: unknown = original;
    let helpActive = true;
    const closeButton = { focus: vi.fn(() => { activeElement = closeButton; }) };
    vi.stubGlobal('document', { get activeElement() { return activeElement; } });
    const onClose = vi.fn();
    expand(EditorHelpDialog({ onClose }));
    harness.refs[0].current = {
      getAttribute: () => helpActive ? 'true' : null,
      querySelector: () => closeButton,
      contains: (element: unknown) => element === closeButton,
    };
    const cleanups = harness.effects.splice(0).map((effect) => effect());
    expect(activeElement).toBe(closeButton);
    // DOM已提交closed，新教程layout effect开始聚焦；帮助passive cleanup尚未运行。
    helpActive = false;
    const tutorial = { tutorial: true };
    activeElement = tutorial;
    const onFocus = addEventListener.mock.calls.find(([event]) => event === 'focusin')![1];
    onFocus({ target: tutorial });
    expect(activeElement).toBe(tutorial);
    const onKey = addEventListener.mock.calls.find(([event]) => event === 'keydown')![1];
    const stopPropagation = vi.fn();
    onKey({ key: 'Escape', preventDefault() {}, stopPropagation });
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    cleanups.forEach((cleanup) => cleanup?.());
    expect(original.focus).not.toHaveBeenCalled();
  });

  it('目录点击平滑跳转、正文滚动高亮最后一节，目录滚轮受保护', () => {
    const root = editor();
    const nav = flatten(root).find((e) => e.props['aria-label'] === '帮助目录')!;
    expect(nav.props['data-wheel-scroll']).toBe(true);
    expect(flatten(root).find((e) => e.props['data-testid'] === 'help-dialog')?.props['data-wheel-scroll']).toBe(true);
    const scrollTo = vi.fn();
    harness.refs[1].current = {
      querySelector: () => ({ offsetTop: 400 }), scrollTo,
      getBoundingClientRect: () => ({ top: 10 }),
      querySelectorAll: () => [{ getBoundingClientRect: () => ({ top: 20 }), dataset: { helpSection: 'panels' } }],
      scrollTop: 500, clientHeight: 200, scrollHeight: 700,
    };
    const navButton = flatten(root).find((e) => e.props['data-testid'] === 'help-nav-panels')!;
    (navButton.props.onClick as () => void)();
    expect(scrollTo).toHaveBeenCalledWith({ top: 384, behavior: 'smooth' });
    const scroll = flatten(root).find((e) => e.props.onScroll)!;
    (scroll.props.onScroll as () => void)();
    expect(harness.updates).toContain('panels');
    expect(harness.updates).toContain('files');
  });

  it('主页与个人教程重看仅登录时显示，回调仍清标记并派发事件', () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    for (const view of ['library', 'profile']) {
      harness.view = view;
      const element = flatten(HelpButton()).find((e) => e.props.title && e.props.sections)!;
      const root = expand(element);
      const restart = flatten(root).find((e) => e.props['data-testid'] === 'help-restart')!;
      (restart.props.onClick as () => void)();
      expect(harness.resetTutorial).toHaveBeenLastCalledWith(42, view);
    }
    expect(dispatchEvent).toHaveBeenCalledTimes(2);
    harness.osuId = null;
    const html = renderToStaticMarkup(HelpButton());
    expect(html).not.toContain('重新看一遍本页教程');
  });
});
