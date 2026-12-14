import { describe, expect, it } from 'vitest';
import { installDesktopShortcutGuard } from '@/lib/desktopShortcutGuard';

type Listener = (event: unknown) => void;

function createMockWindow() {
  const listeners = new Map<string, Set<Listener>>();
  const key = (type: string, capture: boolean) => `${type}:${capture ? 'cap' : 'bub'}`;
  return {
    addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const k = key(type, capture);
      let set = listeners.get(k);
      if (!set) {
        set = new Set();
        listeners.set(k, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: Listener, options?: boolean | EventListenerOptions) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      listeners.get(key(type, capture))?.delete(listener);
    },
    dispatch(type: string, capture: boolean, event: Record<string, unknown>) {
      for (const listener of [...(listeners.get(key(type, capture)) ?? [])]) {
        listener(event);
      }
    },
    listenerCount(type: string, capture: boolean) {
      return listeners.get(key(type, capture))?.size ?? 0;
    },
  };
}

function makeKeyEvent(
  key: string,
  target: unknown,
  mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
) {
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    key,
    ctrlKey: Boolean(mods.ctrlKey),
    metaKey: Boolean(mods.metaKey),
    altKey: Boolean(mods.altKey),
    shiftKey: Boolean(mods.shiftKey),
    target,
    get defaultPrevented() {
      return defaultPrevented;
    },
    get propagationStopped() {
      return propagationStopped;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      propagationStopped = true;
    },
  };
}

function makeWheelEvent(mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; defaultPrevented?: boolean } = {}) {
  let defaultPrevented = Boolean(mods.defaultPrevented);
  return {
    ctrlKey: Boolean(mods.ctrlKey),
    metaKey: Boolean(mods.metaKey),
    altKey: Boolean(mods.altKey),
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
  };
}

function makeElement(tagName: string, attrs: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return {
    tagName,
    getAttribute(name: string) {
      return attrs[name] ?? null;
    },
    closest() {
      return null;
    },
    ...extra,
  };
}

describe('installDesktopShortcutGuard', () => {
  it('blocks browser shortcuts on non-editable elements without stopping propagation', () => {
    const win = createMockWindow();
    const cleanup = installDesktopShortcutGuard(win as unknown as Window, { enabled: true });
    const div = makeElement('DIV');

    const cases: Array<[string, { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }?]> = [
      ['F5'],
      ['F12'],
      ['F3'],
      ['F7'],
      ['r', { ctrlKey: true }],
      ['f', { ctrlKey: true }],
      ['p', { ctrlKey: true }],
      ['s', { ctrlKey: true }],
      ['u', { ctrlKey: true }],
      ['w', { ctrlKey: true }],
      ['I', { ctrlKey: true, shiftKey: true }],
      ['+', { ctrlKey: true }],
      ['-', { ctrlKey: true }],
      ['0', { ctrlKey: true }],
      ['ArrowLeft', { altKey: true }],
      ['ArrowRight', { altKey: true }],
    ];

    for (const [key, mods] of cases) {
      const event = makeKeyEvent(key, div, mods);
      win.dispatch('keydown', true, event);
      expect(event.defaultPrevented, `expected ${key} to be prevented`).toBe(true);
      expect(event.propagationStopped).toBe(false);
    }

    cleanup();
  });

  it('does not block Escape, Space, Enter, Tab, or plain letters', () => {
    const win = createMockWindow();
    const cleanup = installDesktopShortcutGuard(win as unknown as Window, { enabled: true });
    const div = makeElement('DIV');

    for (const key of ['Escape', ' ', 'Enter', 'Tab', 'w', 'e', 'r', 'a']) {
      const event = makeKeyEvent(key, div);
      win.dispatch('keydown', true, event);
      expect(event.defaultPrevented, `expected ${key} not to be prevented`).toBe(false);
    }

    cleanup();
  });

  it('allows text-editing shortcuts inside editable inputs while still blocking browser actions', () => {
    const win = createMockWindow();
    const cleanup = installDesktopShortcutGuard(win as unknown as Window, { enabled: true });
    const textInput = makeElement('INPUT', { type: 'text' });
    const textarea = makeElement('TEXTAREA');
    const editableDiv = makeElement('DIV', {}, { isContentEditable: true });

    for (const target of [textInput, textarea, editableDiv]) {
      for (const key of ['c', 'v', 'x', 'a', 'z', 'y']) {
        const event = makeKeyEvent(key, target, { ctrlKey: true });
        win.dispatch('keydown', true, event);
        expect(event.defaultPrevented).toBe(false);
      }

      const altGr = makeKeyEvent('@', target, { ctrlKey: true, altKey: true });
      win.dispatch('keydown', true, altGr);
      expect(altGr.defaultPrevented).toBe(false);

      for (const [key, mods] of [
        ['F5', {}],
        ['F12', {}],
        ['f', { ctrlKey: true }],
        ['r', { ctrlKey: true }],
        ['p', { ctrlKey: true }],
        ['w', { ctrlKey: true }],
        ['ArrowLeft', { altKey: true }],
      ] as const) {
        const blocked = makeKeyEvent(key, target, mods);
        win.dispatch('keydown', true, blocked);
        expect(blocked.defaultPrevented).toBe(true);
      }
    }

    cleanup();
  });

  it('treats non-text inputs (range, checkbox, button) as non-editable', () => {
    const win = createMockWindow();
    const cleanup = installDesktopShortcutGuard(win as unknown as Window, { enabled: true });

    for (const target of [
      makeElement('INPUT', { type: 'range' }),
      makeElement('INPUT', { type: 'checkbox' }),
      makeElement('BUTTON'),
    ]) {
      const ctrlC = makeKeyEvent('c', target, { ctrlKey: true });
      win.dispatch('keydown', true, ctrlC);
      expect(ctrlC.defaultPrevented).toBe(true);
    }

    cleanup();
  });

  it('blocks unhandled Ctrl/Meta+Wheel zoom while preserving already-handled and Alt+Wheel events', () => {
    const win = createMockWindow();
    const cleanup = installDesktopShortcutGuard(win as unknown as Window, { enabled: true });

    const ctrlWheel = makeWheelEvent({ ctrlKey: true });
    win.dispatch('wheel', false, ctrlWheel);
    expect(ctrlWheel.defaultPrevented).toBe(true);

    const metaWheel = makeWheelEvent({ metaKey: true });
    win.dispatch('wheel', false, metaWheel);
    expect(metaWheel.defaultPrevented).toBe(true);

    const handledWheel = makeWheelEvent({ ctrlKey: true, defaultPrevented: true });
    win.dispatch('wheel', false, handledWheel);
    expect(handledWheel.defaultPrevented).toBe(true);

    const altWheel = makeWheelEvent({ altKey: true });
    win.dispatch('wheel', false, altWheel);
    expect(altWheel.defaultPrevented).toBe(false);

    const plainWheel = makeWheelEvent();
    win.dispatch('wheel', false, plainWheel);
    expect(plainWheel.defaultPrevented).toBe(false);

    cleanup();
  });

  it('does nothing when disabled and removes listeners on cleanup', () => {
    const win = createMockWindow();
    const disabledCleanup = installDesktopShortcutGuard(win as unknown as Window, { enabled: false });
    expect(win.listenerCount('keydown', true)).toBe(0);
    expect(win.listenerCount('wheel', false)).toBe(0);
    disabledCleanup();

    const enabledCleanup = installDesktopShortcutGuard(win as unknown as Window, { enabled: true });
    expect(win.listenerCount('keydown', true)).toBe(1);
    expect(win.listenerCount('wheel', false)).toBe(1);
    enabledCleanup();
    expect(win.listenerCount('keydown', true)).toBe(0);
    expect(win.listenerCount('wheel', false)).toBe(0);
  });
});
