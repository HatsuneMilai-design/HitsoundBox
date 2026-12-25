// @vitest-environment jsdom
import { editorInputBlocked, useModalEscape } from '@/editor/editorModal';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HsbSlider, computeSliderFill, Pagination, getPaginationRange, SampleSetPicker, SegmentedControl,
  ConfirmDialogHost, confirmDialog, alertDialog, promptDialog } from '@/components/ui';

let root: Root;
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const ok = () => find('[data-testid="hsb-confirm-ok"]');
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('fills from zero on asymmetric scales and clamps both ends', () => {
  expect(computeSliderFill(25)).toEqual({ startPct: 0, endPct: 25 });
  expect(computeSliderFill(-5, -10, 30)).toEqual({ startPct: 12.5, endPct: 25 });
  expect(computeSliderFill(50, -10, 30)).toEqual({ startPct: 25, endPct: 100 });
  expect(computeSliderFill(-99, -10, 30)).toEqual({ startPct: 0, endPct: 25 });
  expect(computeSliderFill(0, -10, 30, false)).toEqual({ startPct: 0, endPct: 25 });
  expect(computeSliderFill(10, 1, 1)).toEqual({ startPct: 0, endPct: 0 });
  expect(computeSliderFill(Infinity, -10, 30)).toEqual({ startPct: 25, endPct: 100 });
  expect(computeSliderFill(0, -Number.MAX_VALUE, Number.MAX_VALUE)).toEqual({ startPct: 50, endPct: 50 });
});

it('forwards range events inside a pointer gesture', () => {
  const calls: unknown[] = [];
  act(() => root.render(h(HsbSlider, { value: 5, onValueChange: v => calls.push(v),
    onPointerDown: () => calls.push('down'), onPointerUp: () => calls.push('up') })));
  const input = find('input[type=range]');
  act(() => {
    input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '30');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('pointerup', { bubbles: true }));
  });
  expect(calls).toEqual(['down', 30, 'up']);
});

it('switches sample banks and ignores disabled options', () => {
  const change = vi.fn();
  act(() => root.render(h(SampleSetPicker, { value: 'normal', onValueChange: change, testIdPrefix: 'tp-bank' })));
  expect(find('[aria-pressed=true]').dataset.testid).toBe('tp-bank-normal');
  act(() => find('[data-testid=tp-bank-soft]').click());
  act(() => root.render(h(SegmentedControl, { value: 'soft', onValueChange: change,
    options: [{ value: 'soft', label: 'Soft' }, { value: 'drum', label: 'Drum', disabled: true }] })));
  find('button:disabled').click();
  expect(find('[aria-pressed=true]').textContent).toBe('Soft');
  expect(change).toHaveBeenCalledExactlyOnceWith('soft');
});

it('clamps pagination and hides single pages', () => {
  const change = vi.fn();
  const render = (page: number, totalPages = 10) => act(() =>
    root.render(h(Pagination, { page, totalPages, onPageChange: change })));
  expect(getPaginationRange(5, 10)).toEqual([1, 'ellipsis', 4, 5, 6, 'ellipsis', 10]);
  render(-5);
  find('button:last-child').click();
  expect(change).toHaveBeenCalledWith(2);
  render(12);
  expect(find('[aria-current=page]').textContent).toBe('10');
  expect(find('button:last-child').matches(':disabled')).toBe(true);
  render(1, 1);
  expect(find('nav')).toBeNull();
  render(NaN);
  expect(find('[aria-current=page]')?.textContent).toBe('1');
  render(1, Infinity);
  expect(find('nav')).toBeNull();
});

it('settles only the visible request on rapid double click and serves FIFO', async () => {
  act(() => root.render(h(ConfirmDialogHost)));
  const pending: Promise<unknown>[] = [];
  act(() => { pending.push(confirmDialog('first'), promptDialog({ description: 'second', defaultValue: 'abc' }), alertDialog('third')); });
  expect(document.body.textContent).toContain('first');
  expect(document.body.textContent).not.toContain('second');
  act(() => { const button = ok(); button.click(); button.click(); });
  expect(await pending[0]).toBe(true);
  expect(document.body.textContent).toContain('second');
  act(() => ok().click());
  expect(await pending[1]).toBe('abc');
  expect(document.body.textContent).toContain('third');
  act(() => ok().click());
  expect(await pending[2]).toBeUndefined();
});

for (const kind of ['confirm', 'prompt']) {
  it.each(['Escape', 'close', 'overlay'])('cancels ' + kind + ' by %s', async method => {
    act(() => root.render(h(ConfirmDialogHost)));
    let result!: Promise<unknown>;
    act(() => { result = kind === 'confirm' ? confirmDialog('abc') : promptDialog('abc'); });
    await new Promise(resolve => setTimeout(resolve, 5));
    act(() => {
      if (method === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else if (method === 'close') find('[data-slot=dialog-close]').click();
      else {
        const overlay = find('[data-slot=dialog-overlay]');
        overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
        overlay.click();
      }
    });
    expect(find('[data-testid=hsb-confirm-dialog]')).toBeNull();
    expect(await result).toBe(kind === 'confirm' ? false : null);
  });
}

it('drains the entire queue on unmount', async () => {
  act(() => root.render(h(ConfirmDialogHost)));
  const pending: Promise<unknown>[] = [];
  act(() => { pending.push(confirmDialog('a'), promptDialog('b'), alertDialog('c')); });
  act(() => root.render(null));
  expect(await Promise.all(pending)).toEqual([false, null, undefined]);
});

it('blocks editor shortcuts and gives Escape to the top confirmation only', async () => {
  const closeEditor = vi.fn();
  function EditorLayer() {
    useModalEscape(true, closeEditor);
    return h(ConfirmDialogHost);
  }
  act(() => root.render(h(EditorLayer)));
  let answer!: Promise<boolean>;
  act(() => { answer = confirmDialog('delete?'); });
  expect.soft(editorInputBlocked()).toBe(true);
  act(() => { ok().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(closeEditor).not.toHaveBeenCalled();
  expect(await answer).toBe(false);
});

it('keeps the existing control subpaths consistent with the barrel', async () => {
  expect((await import('@/components/ui/hsb-slider')).computeSliderFill).toBe(computeSliderFill);
  expect((await import('@/components/ui/pagination')).getPaginationRange).toBe(getPaginationRange);
  expect((await import('@/components/ui/segmented-control')).SAMPLE_SET_OPTIONS.map(x => x.value)).toEqual(['normal', 'soft', 'drum']);
});

it.each([{ isComposing: true }, { keyCode: 229 }])('P2-01 ignores IME Enter %j', flags => {
  act(() => root.render(h(ConfirmDialogHost)));
  act(() => { void promptDialog('name'); });
  act(() => { find('input').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', ...flags })); });
  expect(ok()).toBeTruthy();
});

it('P2-02 restores the first trigger only after FIFO drains', async () => {
  act(() => root.render(h(ConfirmDialogHost)));
  const trigger = document.body.appendChild(document.createElement('button'));
  trigger.focus();
  act(() => { void confirmDialog('first'); void promptDialog('second'); });
  act(() => ok().click());
  await new Promise(resolve => setTimeout(resolve, 15));
  expect(document.activeElement).not.toBe(trigger);
  act(() => ok().click());
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
});

it('P1-06 cancels only the signal owner, including pre-aborted and queued prompts', async () => {
  act(() => root.render(h(ConfirmDialogHost)));
  const owner = new AbortController();
  const pending: Promise<unknown>[] = [];
  act(() => {
    pending.push(confirmDialog({ description: 'delete', signal: owner.signal }), confirmDialog('keep'),
      promptDialog({ description: 'queued', signal: owner.signal }));
    owner.abort();
    pending.push(promptDialog({ description: 'late', signal: owner.signal }));
  });
  expect(document.body.textContent).toContain('keep');
  act(() => ok().click());
  expect(ok()).toBeNull();
  expect(await Promise.all(pending)).toEqual([false, true, null, null]);
});

it('P1-06 binds cancellation to view and signed-in user in both shells', async () => {
  const { readFileSync } = await import('node:fs');
  for (const app of ['desktop', 'web']) {
    const source = readFileSync('../' + app + '/src/App.tsx', 'utf8');
    expect(source).toContain('useLayoutEffect(() => cancelAll, [view, user?.id])');
  }
});

it.each([NaN, Infinity, -Infinity])('P2-04 normalizes %s to min for thumb and fill', value => {
  act(() => root.render(h(HsbSlider, { value, min: 3, max: 11 })));
  expect(find('input').getAttribute('value')).toBe('3');
  expect(find('input').style.getPropertyValue('--hsb-fill-end')).toBe('0%');
});

it('P2-04 suppresses read-only input and wheel callbacks', () => {
  const change = vi.fn();
  act(() => root.render(h(HsbSlider, { value: 3, readOnly: true, wheelStep: 1, onValueChange: change, onChange: change })));
  const input = find('input');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '4');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
  });
  expect(change).not.toHaveBeenCalled();
});

it.each([[2, -1, [5]], [2, 0, []], [0, -1, []], [Infinity, -1, []], [-2, -1, []]] as const)(
  'P2-05 snaps from min with step %s and delta %s', (step, deltaY, expected) => {
    const change = vi.fn();
    act(() => root.render(h(HsbSlider, { value: 3, min: 3, step, wheelStep: 2, onValueChange: change })));
    act(() => { find('input').dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true })); });
    expect(change.mock.calls.flat()).toEqual(expected);
  });

it('A26: HsbSlider 校验非有限 max，并以 passive:false 原生监听阻止滚轮穿透并支持滚轮事务起止回调', () => {
  vi.useFakeTimers();
  try {
    const change = vi.fn();
    const onWheelBegin = vi.fn();
    const onWheelEnd = vi.fn();
    const addSpy = vi.spyOn(HTMLInputElement.prototype, 'addEventListener');
    act(() => root.render(h(HsbSlider, {
      value: 10, min: 0, max: NaN, step: 1, wheelStep: 5,
      onValueChange: change, onWheelBegin, onWheelEnd,
    })));
    const input = find('input');
    expect(Number.isFinite(Number(input.getAttribute('max')))).toBe(true);
    expect(addSpy.mock.calls.some(([type, , opts]) => type === 'wheel' && typeof opts === 'object' && opts?.passive === false)).toBe(true);

    const ev1 = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    const ev2 = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    act(() => {
      input.dispatchEvent(ev1);
      input.dispatchEvent(ev2);
    });
    expect(ev1.defaultPrevented).toBe(true);
    expect(change).toHaveBeenCalledWith(15);
    expect(Number.isNaN(change.mock.calls[0][0])).toBe(false);
    expect(onWheelBegin).toHaveBeenCalledTimes(1);
    expect(onWheelEnd).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(400); });
    expect(onWheelEnd).toHaveBeenCalledTimes(1);
    addSpy.mockRestore();
  } finally {
    vi.useRealTimers();
  }
});
