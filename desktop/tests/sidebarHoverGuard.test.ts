import { describe, expect, it, vi } from 'vitest';
import { attachSidebarDragListeners, createSidebarHoverGuard } from '@/desktop/sidebarHoverGuard';

describe('sidebar hover guard', () => {
  it.each([
    ['panel drag', 1], ['canvas pan', 4], ['slider drag', 1], ['text selection', 1],
    ['secondary button', 2], ['multiple buttons', 3],
  ] as const)('blocks entry during %s', (_, buttons) => {
    expect(createSidebarHoverGuard().canExpandOnMouseEnter(buttons)).toBe(false);
  });

  it('recovers a missed pointer release on button-free entry', () => {
    const guard = createSidebarHoverGuard();
    guard.onPointerDown();
    expect(guard.isDragActive()).toBe(true);
    expect(guard.isDragActive(0)).toBe(false);
    expect(guard.canExpandOnMouseEnter(0)).toBe(true);
    expect(guard.isDragActive()).toBe(false);
  });

  it.each(['onDragEnd', 'onDrop'] as const)('keeps internal drags active until %s', finish => {
    const guard = createSidebarHoverGuard();
    guard.onPointerDown();
    guard.onDragStart();
    guard.onPointerCancel();
    guard.onDragEnter();
    guard.onDragLeave(true);
    expect(guard.canExpandOnMouseEnter(0)).toBe(false);
    guard[finish]();
    expect(guard.canExpandOnMouseEnter(0)).toBe(true);
  });

  it('balances nested external entries and clears depth on window exit or drop', () => {
    const guard = createSidebarHoverGuard();
    for (const finish of [() => guard.onDragLeave(), () => guard.onDragLeave(true), guard.onDrop]) {
      guard.onDragLeave();
      guard.onDragEnter();
      guard.onDragEnter();
      guard.onDragLeave();
      expect(guard.canExpandOnMouseEnter(0)).toBe(false);
      finish();
      expect(guard.canExpandOnMouseEnter(0)).toBe(true);
    }
  });

  it('captures child events before stopped bubbling and removes every listener', () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const add = vi.spyOn(win, 'addEventListener');
    const remove = vi.spyOn(win, 'removeEventListener');
    const guard = createSidebarHoverGuard();
    const cleanup = attachSidebarDragListeners(win, doc, guard);
    const fire = (type: string) => win.dispatchEvent(new Event(type));
    // Model the child dispatch phases in Vitest's Node environment.
    const childEvent = new Event('pointerdown', { bubbles: true });
    const child = new EventTarget();
    child.addEventListener('pointerdown', event => event.stopPropagation());
    for (const [type, listener, options] of add.mock.calls) {
      expect(options).toMatchObject({ capture: true });
      if (type === childEvent.type && typeof listener === 'function') listener(childEvent);
    }
    child.dispatchEvent(childEvent);
    expect(childEvent.cancelBubble).toBe(true);
    expect(guard.isDragActive()).toBe(true);
    for (const release of ['pointerup', 'mouseup', 'pointercancel']) {
      fire('mousedown');
      expect(guard.canExpandOnMouseEnter(1)).toBe(false);
      fire(release);
      expect(guard.isDragActive()).toBe(false);
      expect(guard.canExpandOnMouseEnter(0)).toBe(true);
    }
    for (const reset of ['blur', 'visibilitychange']) {
      fire('pointerdown');
      fire('dragenter');
      fire('dragstart');
      doc.hidden = false;
      doc.dispatchEvent(new Event('visibilitychange'));
      expect(guard.isDragActive(0)).toBe(true);
      if (reset === 'blur') fire('blur');
      else {
        doc.hidden = true;
        doc.dispatchEvent(new Event('visibilitychange'));
      }
      expect(guard.isDragActive()).toBe(false);
    }
    cleanup();
    expect(remove.mock.calls).toEqual(add.mock.calls);
    guard.onPointerDown();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(guard.isDragActive()).toBe(true);
  });
});

it.each(['internal', 'external'])('recovers stale %s drag only on button-free movement', kind => {
  const guard = createSidebarHoverGuard();
  guard.onPointerDown();
  if (kind === 'internal') guard.onDragStart();
  else { guard.onDragEnter(); guard.onDragEnter(); }
  expect(guard.canExpandOnMouseMove(1)).toBe(false);
  expect(guard.canExpandOnMouseEnter(0)).toBe(false);
  expect(guard.canExpandOnMouseMove(0)).toBe(true);
  expect(guard.isDragActive()).toBe(false);
  expect(guard.canExpandOnMouseEnter(0)).toBe(true);
});
