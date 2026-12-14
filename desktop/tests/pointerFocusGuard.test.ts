import { describe, expect, it, vi } from 'vitest';
import { installPointerFocusGuard, isTransientPointerControl } from '@/lib/pointerFocusGuard';

interface MockElement {
  nodeType: number;
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
  parentElement: MockElement | null;
  attrs: Record<string, string>;
  overlayMatch: boolean;
  blur: ReturnType<typeof vi.fn>;
  getAttribute: (name: string) => string | null;
  contains: (target: unknown) => boolean;
  closest: (selector: string) => MockElement | null;
}

function makeEl(
  tagName: string,
  opts: {
    type?: string;
    attrs?: Record<string, string>;
    parent?: MockElement | null;
    isContentEditable?: boolean;
    overlayMatch?: boolean;
  } = {},
): MockElement {
  const attrs = opts.attrs ?? {};
  const el: MockElement = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    type: opts.type,
    isContentEditable: opts.isContentEditable ?? false,
    parentElement: opts.parent ?? null,
    attrs,
    overlayMatch: opts.overlayMatch ?? false,
    blur: vi.fn(),
    getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
    contains(target: unknown) {
      let cur = target as MockElement | null;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    closest() {
      let cur: MockElement | null = el;
      while (cur) {
        if (cur.overlayMatch) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
  };
  return el;
}

function createMockDoc() {
  const body = makeEl('body');
  const documentElement = makeEl('html');
  let activeElement: MockElement | null = body;
  const listeners = new Map<string, Set<(e: unknown) => void>>();

  const doc = {
    body,
    documentElement,
    get activeElement() {
      return activeElement;
    },
    setActive(el: MockElement | null) {
      activeElement = el;
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
  };

  return doc;
}

describe('pointerFocusGuard', () => {
  it('identifies buttons and non-text controls while excluding text inputs, textarea, select and contenteditable', () => {
    expect(isTransientPointerControl(makeEl('button') as unknown as Element)).toBe(true);
    expect(isTransientPointerControl(makeEl('summary') as unknown as Element)).toBe(true);
    expect(isTransientPointerControl(makeEl('a') as unknown as Element)).toBe(true);
    expect(isTransientPointerControl(makeEl('div', { attrs: { role: 'tab' } }) as unknown as Element)).toBe(true);
    expect(isTransientPointerControl(makeEl('input', { type: 'range', attrs: { type: 'range' } }) as unknown as Element)).toBe(true);
    expect(isTransientPointerControl(makeEl('input', { type: 'checkbox', attrs: { type: 'checkbox' } }) as unknown as Element)).toBe(true);

    expect(isTransientPointerControl(makeEl('input', { type: 'text', attrs: { type: 'text' } }) as unknown as Element)).toBe(false);
    expect(isTransientPointerControl(makeEl('input', { type: 'number', attrs: { type: 'number' } }) as unknown as Element)).toBe(false);
    expect(isTransientPointerControl(makeEl('textarea') as unknown as Element)).toBe(false);
    expect(isTransientPointerControl(makeEl('select') as unknown as Element)).toBe(false);
    expect(isTransientPointerControl(makeEl('div', { isContentEditable: true, attrs: { role: 'button' } }) as unknown as Element)).toBe(false);
  });

  it('blurs a button immediately after a pointer click (including clicking its inner icon) so it does not keep focus or steal shortcuts', () => {
    const doc = createMockDoc();
    const button = makeEl('button');
    const icon = makeEl('svg', { parent: button });
    button.blur.mockImplementation(() => doc.setActive(doc.body));

    const dispose = installPointerFocusGuard(doc as unknown as Document);
    try {
      doc.dispatch('pointerdown', { pointerType: 'mouse', target: icon });
      doc.setActive(button);
      doc.dispatch('click', { detail: 1, target: icon });
      expect(button.blur).toHaveBeenCalledTimes(1);
      expect(doc.activeElement).toBe(doc.body);
    } finally {
      dispose();
    }
  });

  it('preserves keyboard focus when a button is activated via keyboard (detail === 0)', () => {
    const doc = createMockDoc();
    const button = makeEl('button');
    doc.setActive(button);

    const dispose = installPointerFocusGuard(doc as unknown as Document);
    try {
      doc.dispatch('click', { detail: 0, target: button });
      expect(button.blur).not.toHaveBeenCalled();
      expect(doc.activeElement).toBe(button);
    } finally {
      dispose();
    }
  });

  it('blurs a range input or button after pointerup even when click does not fire (e.g. drag-off or slider drag)', () => {
    vi.useFakeTimers();
    const doc = createMockDoc();
    const range = makeEl('input', { type: 'range', attrs: { type: 'range' } });
    range.blur.mockImplementation(() => doc.setActive(doc.body));

    const dispose = installPointerFocusGuard(doc as unknown as Document);
    try {
      doc.dispatch('pointerdown', { pointerType: 'mouse', target: range });
      doc.setActive(range);
      doc.dispatch('pointerup', { pointerType: 'mouse', target: doc.body });
      vi.runAllTimers();
      expect(range.blur).toHaveBeenCalledTimes(1);
      expect(doc.activeElement).toBe(doc.body);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });

  it('does not blur an expanded menu trigger or a newly focused input opened by a button click', () => {
    const doc = createMockDoc();
    const trigger = makeEl('button', { attrs: { 'aria-expanded': 'true' } });
    const opener = makeEl('button');
    const dialogInput = makeEl('input', { type: 'text', attrs: { type: 'text' } });

    const dispose = installPointerFocusGuard(doc as unknown as Document);
    try {
      doc.dispatch('pointerdown', { pointerType: 'mouse', target: trigger });
      doc.setActive(trigger);
      doc.dispatch('click', { detail: 1, target: trigger });
      expect(trigger.blur).not.toHaveBeenCalled();

      // Clicking opener focuses dialogInput during React onClick before bubble click reaches document.
      doc.dispatch('pointerdown', { pointerType: 'mouse', target: opener });
      doc.setActive(dialogInput);
      doc.dispatch('click', { detail: 1, target: opener });
      expect(opener.blur).not.toHaveBeenCalled();
      expect(dialogInput.blur).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('blurs a lingering focused button when the mouse moves outside it to another area, while leaving text inputs and overlay menus alone', () => {
    const doc = createMockDoc();
    const button = makeEl('button');
    const canvas = makeEl('canvas');
    const textInput = makeEl('input', { type: 'text', attrs: { type: 'text' } });
    const menuItem = makeEl('button', { overlayMatch: true });

    const dispose = installPointerFocusGuard(doc as unknown as Document);
    try {
      // Moving within the button itself does not blur yet.
      doc.setActive(button);
      doc.dispatch('pointermove', { pointerType: 'mouse', target: button });
      expect(button.blur).not.toHaveBeenCalled();

      // Moving to the canvas releases button focus.
      doc.dispatch('pointermove', { pointerType: 'mouse', target: canvas });
      expect(button.blur).toHaveBeenCalledTimes(1);

      // Moving away from a text input keeps typing focus.
      doc.setActive(textInput);
      doc.dispatch('pointermove', { pointerType: 'mouse', target: canvas });
      expect(textInput.blur).not.toHaveBeenCalled();

      // Moving while inside an open overlay menu/dialog keeps overlay focus.
      doc.setActive(menuItem);
      doc.dispatch('pointermove', { pointerType: 'mouse', target: canvas });
      expect(menuItem.blur).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
