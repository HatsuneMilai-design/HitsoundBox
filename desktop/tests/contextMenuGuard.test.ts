import { describe, it, expect, vi } from 'vitest';
import { installDesktopContextMenuGuard, isEditableContextMenuTarget } from '@/lib/contextMenuGuard';

interface MockEl {
  nodeType: number;
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  parentElement: MockEl | null;
  attrs: Record<string, string>;
  getAttribute: (name: string) => string | null;
  closest: (selector: string) => MockEl | null;
}

function makeEl(
  tagName: string,
  opts: {
    type?: string;
    isContentEditable?: boolean;
    parent?: MockEl | null;
    attrs?: Record<string, string>;
  } = {},
): MockEl {
  const attrs = opts.attrs ?? {};
  const el: MockEl = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    type: opts.type,
    isContentEditable: opts.isContentEditable ?? false,
    parentElement: opts.parent ?? null,
    attrs,
    getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
    closest: () => {
      let cur: MockEl | null = el;
      while (cur) {
        if (cur.isContentEditable) return cur;
        const ce = cur.attrs.contenteditable;
        if (ce === 'true' || ce === '' || ce === 'plaintext-only') return cur;
        cur = cur.parentElement;
      }
      return null;
    },
  };
  return el;
}

function createMockDoc() {
  const listeners = new Map<string, { fn: (e: unknown) => void; capture: boolean }[]>();
  const doc = {
    addEventListener(type: string, fn: (e: unknown) => void, capture = false) {
      const list = listeners.get(type) ?? [];
      list.push({ fn, capture });
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (e: unknown) => void, capture = false) {
      const list = listeners.get(type) ?? [];
      listeners.set(
        type,
        list.filter((entry) => entry.fn !== fn || entry.capture !== capture),
      );
    },
    dispatchContextMenu(target: unknown, defaultPrevented = false) {
      const event = {
        target,
        defaultPrevented,
        preventDefault: vi.fn(() => {
          event.defaultPrevented = true;
        }),
      };
      for (const entry of listeners.get('contextmenu') ?? []) {
        entry.fn(event);
      }
      return { event, listeners: listeners.get('contextmenu') ?? [] };
    },
  };
  return doc;
}

describe('contextMenuGuard', () => {
  it('identifies editable text targets vs non-text controls', () => {
    const textInput = makeEl('input', { type: 'text' });
    const searchInput = makeEl('input', { type: 'search' });
    const checkbox = makeEl('input', { type: 'checkbox' });
    const range = makeEl('input', { type: 'range' });
    const textarea = makeEl('textarea');
    const editableDiv = makeEl('div', { isContentEditable: true, attrs: { contenteditable: 'true' } });
    const textNode: MockEl = {
      nodeType: 3,
      parentElement: editableDiv,
      attrs: {},
      getAttribute: () => null,
      closest: () => null,
    };
    const button = makeEl('button');

    expect(isEditableContextMenuTarget(textInput as unknown as EventTarget)).toBe(true);
    expect(isEditableContextMenuTarget(searchInput as unknown as EventTarget)).toBe(true);
    expect(isEditableContextMenuTarget(textarea as unknown as EventTarget)).toBe(true);
    expect(isEditableContextMenuTarget(editableDiv as unknown as EventTarget)).toBe(true);
    expect(isEditableContextMenuTarget(textNode as unknown as EventTarget)).toBe(true);
    expect(isEditableContextMenuTarget(checkbox as unknown as EventTarget)).toBe(false);
    expect(isEditableContextMenuTarget(range as unknown as EventTarget)).toBe(false);
    expect(isEditableContextMenuTarget(button as unknown as EventTarget)).toBe(false);
  });

  it('prevents native contextmenu on non-editable targets when enabled and allows editable targets', () => {
    const doc = createMockDoc();
    const cleanup = installDesktopContextMenuGuard(doc as unknown as Document, { enabled: true });

    const div = makeEl('div');
    const button = makeEl('button');
    const link = makeEl('a');
    const checkbox = makeEl('input', { type: 'checkbox' });
    const textInput = makeEl('input', { type: 'text' });
    const textarea = makeEl('textarea');

    expect(doc.dispatchContextMenu(div).event.defaultPrevented).toBe(true);
    expect(doc.dispatchContextMenu(button).event.defaultPrevented).toBe(true);
    expect(doc.dispatchContextMenu(link).event.defaultPrevented).toBe(true);
    expect(doc.dispatchContextMenu(checkbox).event.defaultPrevented).toBe(true);
    expect(doc.dispatchContextMenu(textInput).event.defaultPrevented).toBe(false);
    expect(doc.dispatchContextMenu(textarea).event.defaultPrevented).toBe(false);

    cleanup();
    expect(doc.dispatchContextMenu(div).event.defaultPrevented).toBe(false);
  });

  it('does not attach when disabled and registers in bubble phase without double-preventing', () => {
    const doc = createMockDoc();
    const disabledCleanup = installDesktopContextMenuGuard(doc as unknown as Document, { enabled: false });
    const div = makeEl('div');
    expect(doc.dispatchContextMenu(div).listeners).toHaveLength(0);
    disabledCleanup();

    const enabledCleanup = installDesktopContextMenuGuard(doc as unknown as Document, { enabled: true });
    const res = doc.dispatchContextMenu(div, true);
    expect(res.listeners[0]?.capture).toBe(false);
    expect(res.event.preventDefault).not.toHaveBeenCalled();

    enabledCleanup();
  });
});
