import { afterEach, expect, it, vi } from 'vitest';
import { startNoteDrag } from '../src/editor/noteDrag';

function setup(buttonTarget = false) {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  const event = {
    button: 0, clientX: 20, clientY: 30, pointerId: 1,
    target: { closest: (selector: string) => buttonTarget && selector === 'button' },
    preventDefault: vi.fn(),
  };
  const detach = vi.fn(() => ({ x: 12, y: 18 }));
  const move = vi.fn();
  const cleanup = { current: null };
  startNoteDrag(event as unknown as React.PointerEvent<HTMLDivElement>, { current: null }, cleanup, detach, move);
  function send(type: string, x: number, id = 1) {
    win.dispatchEvent(Object.assign(new Event(type), { pointerId: id, clientX: x, clientY: 30 }));
  }
  return { detach, move, cleanup, send, event };
}

afterEach(() => vi.unstubAllGlobals());

it('continues the original pointer gesture from the clamped opening position', () => {
  const { send, detach, move } = setup();
  send('pointermove', 80, 2);
  send('pointermove', 25);
  expect(detach).not.toHaveBeenCalled();
  send('pointermove', 26);
  expect(detach).toHaveBeenCalledWith(26, 30);
  send('pointerup', 26, 2);
  send('pointermove', 40);
  expect(move).toHaveBeenLastCalledWith(26, 18);
});

it('leaves dragbar button clicks alone', () => {
  const { send, detach, event } = setup(true);
  send('pointermove', 40);
  expect(detach).not.toHaveBeenCalled();
  expect(event.preventDefault).not.toHaveBeenCalled();
});

it.each(['pointercancel', 'blur', 'pointerup'])('ends the active drag on %s', (end) => {
  const { send, move, cleanup } = setup();
  send('pointermove', 26);
  send('pointermove', 30);
  expect(move).toHaveBeenCalledTimes(1);
  send(end, 30);
  send('pointermove', 50);
  expect(move).toHaveBeenCalledTimes(1);
  expect(cleanup.current).toBeNull();
});
