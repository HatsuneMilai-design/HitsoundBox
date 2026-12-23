// @vitest-environment jsdom
import { act, createElement, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { MidiMixerPopover } from '@/editor/midi/MidiMixerPopover';
import { MidiPianoRoll } from '@/editor/midi/MidiPianoRoll';
import { RAW_MIDI_MIX } from '@/editor/midi/midiMixer';
import { DEFAULT_MIDI_TRACK, addNote, type MidiTrack } from '@/editor/midi/midiTrack';
import { beginCustomTimbreImport } from '@/editor/midi/customTimbre';

beforeEach(() => {
  onTestFinished(() => { vi.unstubAllGlobals(); });
});

function recordingContext() {
  const strokes: [string, ...number[]][] = [];
  const fills: [string, ...number[]][] = [];
  let path: number[] = [];
  const noop = () => {};
  return {
    strokes, fills, strokeStyle: '', fillStyle: '',
    save: noop, restore: noop, scale: noop, roundRect: noop, rect: noop, clip: noop,
    fillText: noop, fill: noop, arc: noop,
    clearRect() { strokes.length = fills.length = 0; },
    beginPath() { path = []; },
    moveTo(x: number, y: number) { path.push(x, y); },
    lineTo(x: number, y: number) { path.push(x, y); },
    stroke() { strokes.push([this.strokeStyle, ...path]); },
    fillRect(...rect: number[]) { fills.push([this.fillStyle, ...rect]); },
  };
}

function mountSnapRoll(opts?: {
  note?: { time: number; length: number; pitch: number; velocity: number };
  visibleRange?: { start: number; end: number };
  currentTime?: number;
  objectSnapTimes?: number[];
}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const key = 'hsb.midi.objectSnapEnabled';
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, '1');
  const div = document.createElement('div');
  const root = createRoot(div);
  const grid = recordingContext();
  const lane = recordingContext();
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    function (this: HTMLCanvasElement) {
      return (this.classList.contains('editor-midi-grid-canvas') ? grid : lane) as unknown as CanvasRenderingContext2D;
    },
  );
  onTestFinished(() => {
    act(() => root.unmount());
    context.mockRestore();
    vi.useRealTimers();
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  });

  // At 2 ms/px the note spans x=250..350. The next object is off the beat grid at x=506.
  const initial = addNote(DEFAULT_MIDI_TRACK, opts?.note ?? { time: 500, length: 200, pitch: 60, velocity: 0.8 });
  let renderedTrack = initial;
  let currentTime = opts?.currentTime ?? 1000;
  let clockListener: (() => void) | undefined;
  const onWheelSeek = (e: WheelEvent) => { currentTime += e.deltaY; };
  const subscribeClock = (listener: () => void) => {
    clockListener = listener;
    return () => { clockListener = undefined; };
  };
  const trackChanged = vi.fn();
  let setOverride: React.Dispatch<React.SetStateAction<{ visibleRange?: { start: number; end: number }; viewRev?: number }>> | null = null;
  function Parent() {
    const [track, setTrack] = useState(initial);
    const [override, setOv] = useState<{ visibleRange?: { start: number; end: number }; viewRev?: number }>({});
    useEffect(() => {
      renderedTrack = track;
    }, [track]);
    useEffect(() => {
      setOverride = setOv;
      return () => { setOverride = null; };
    }, []);
    return createElement(MidiPianoRoll, {
      open: true, active: true, track, onTrackChange: (update) => { trackChanged(); setTrack(update); }, onClose: () => {},
      samplerStatus: {
        timbre: 'piano', effectiveTimbre: 'piano', state: 'ready', loadedCount: 1, totalCount: 1, message: null,
      },
      onAudition: () => ({ release: () => {} }),
      getVisibleRange: () => override.visibleRange ?? opts?.visibleRange ?? { start: 0, end: 2000 },
      getCurrentTime: () => currentTime, isPlaying: () => false,
      onWheelSeek, subscribeClock,
      viewRev: override.viewRev ?? 1, getGridTicks: () => [], getObjectSnapTimes: () => opts?.objectSnapTimes ?? [500, 700, 1012],
      snapTime: t => Math.round(t / 125) * 125, getDefaultNoteLength: () => 125,
    });
  }
  act(() => root.render(createElement(Parent)));
  const canvas = div.querySelector<HTMLCanvasElement>('.editor-midi-grid-canvas')!;
  const velocity = div.querySelector<HTMLCanvasElement>('.editor-midi-lane-canvas')!;
  canvas.setPointerCapture = vi.fn();
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 400);
  velocity.getBoundingClientRect = () => new DOMRect(0, 400, 1000, 100);
  const drawFrame = () => act(() => { vi.advanceTimersToNextFrame(); });
  drawFrame();

  function pointer(type: string, clientX: number, modifiers: PointerEventInit = {}) {
    act(() => {
      canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 1, button: 0, clientX, clientY: 250, ...modifiers,
      }));
    });
    drawFrame();
  }
  function expectGuide(x: number | null) {
    const gridColor = 'rgba(255, 102, 171, 0.72)';
    const laneColor = 'rgba(255, 102, 171, 0.48)';
    const band = 'rgba(255, 102, 171, 0.14)';
    expect({
      grid: grid.strokes.filter(([color]) => color === gridColor),
      lane: lane.strokes.filter(([color]) => color === laneColor),
      band: grid.fills.filter(([color]) => color === band),
    }).toEqual({
      grid: x === null ? [] : [[gridColor, x + 0.5, 0, x + 0.5, 400]],
      lane: x === null ? [] : [[laneColor, x + 0.5, 0, x + 0.5, 100]],
      band: x === null ? [] : [[band, x - 3, 0, 6, 400]],
    });
  }
  return {
    pointer,
    expectGuide,
    drawFrame,
    trackChanged,
    seek: (time: number, notify = true) => {
      currentTime = time;
      if (notify) {
        act(() => { clockListener?.(); });
        drawFrame();
      }
    },
    altWheel: (deltaY: number) => {
      act(() => {
        canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, altKey: true, deltaY }));
      });
      drawFrame();
    },
    note: () => renderedTrack.notes[0],
    notes: () => renderedTrack.notes,
    clickSnapToggle: () => {
      act(() => { div.querySelector<HTMLButtonElement>('[data-testid="midi-object-snap-btn"]')!.click(); });
      drawFrame();
    },
    pressKey: (key: string) => {
      act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      drawFrame();
    },
    zoomTo: (visibleRange: { start: number; end: number }, viewRev: number) => {
      act(() => { setOverride?.({ visibleRange, viewRev }); });
      drawFrame();
    },
  };
}

it('draws aligned object guides on pointerdown for note bodies, tails and copies', () => {
  const { pointer, expectGuide } = mountSnapRoll();
  pointer('pointerdown', 280, { shiftKey: true });
  expectGuide(250);
  pointer('pointerup', 280);
  pointer('pointerdown', 280);
  expectGuide(250);
  pointer('pointerup', 280);
  pointer('pointerdown', 348);
  expectGuide(350);
  pointer('pointerup', 348);
  pointer('pointerdown', 280, { altKey: true });
  expectGuide(250);
  pointer('pointerup', 280);
});

it('keeps both move guides after a parent update until the anchor leaves snap range', () => {
  const { pointer, expectGuide, note } = mountSnapRoll();
  pointer('pointerdown', 280);
  pointer('pointermove', 532); // 30 px grab offset, 4 px short of the object
  expect(note().time).toBe(1012);
  expectGuide(506);
  pointer('pointermove', 560);
  expectGuide(null);
  pointer('pointerup', 560);
});

it('keeps both resize guides after a parent update and clears them on pointerup', () => {
  const { pointer, expectGuide, note } = mountSnapRoll();
  pointer('pointerdown', 348);
  pointer('pointermove', 502);
  expect(note().length).toBe(512);
  expectGuide(506);
  pointer('pointerup', 502);
  expectGuide(null);
});

for (const [kind, pressX, moveX, field, initial, snapped] of [
  ['move', 280, 532, 'time', 500, 1012],
  ['resize', 348, 502, 'length', 200, 512],
] as const) {
  const objects = [500, 700, 1012, 1212, 1412];

  it(`updates the ${kind} along with both guides on clock and Alt+wheel seeks without another pointermove`, () => {
    const roll = mountSnapRoll({ objectSnapTimes: objects });
    roll.pointer('pointerdown', pressX);
    roll.pointer('pointermove', moveX);
    expect(roll.note()[field]).toBe(snapped);
    roll.seek(1200);
    roll.expectGuide(506);
    expect(roll.note()[field]).toBe(snapped + 200);
    roll.altWheel(200);
    roll.expectGuide(506);
    expect(roll.note()[field]).toBe(snapped + 400);
    roll.seek(1400);
    roll.pointer('pointerup', moveX);
    expect(roll.note()[field]).toBe(snapped + 400);
    expect(roll.trackChanged).toHaveBeenCalledTimes(3);
    roll.expectGuide(null);
  });

  it(`commits the final ${kind} if the view changes before the next clock notification`, () => {
    const roll = mountSnapRoll({ objectSnapTimes: objects });
    roll.pointer('pointerdown', pressX);
    roll.pointer('pointermove', moveX);
    roll.seek(1200, false);
    roll.pointer('pointerup', moveX);
    expect(roll.note()[field]).toBe(snapped + 200);
    roll.expectGuide(null);
  });

  it(`follows a smooth seek between clock events during ${kind} and uses the release coordinates`, () => {
    const roll = mountSnapRoll({ objectSnapTimes: objects });
    roll.pointer('pointerdown', pressX);
    roll.pointer('pointermove', moveX);
    roll.seek(1200, false);
    roll.drawFrame();
    roll.expectGuide(506);
    expect(roll.note()[field]).toBe(snapped + 200);
    roll.pointer('pointerup', moveX + 100);
    expect(roll.note()[field]).toBe(snapped + 400);
  });

  it(`does not turn a ${kind} handle click into an edit when the viewport scrolls`, () => {
    const roll = mountSnapRoll({ objectSnapTimes: objects });
    roll.pointer('pointerdown', pressX);
    roll.seek(1200);
    roll.pointer('pointermove', pressX);
    roll.pointer('pointerup', pressX);
    expect(roll.note()[field]).toBe(initial);
    expect(roll.trackChanged).not.toHaveBeenCalled();
  });

  it(`falls back to grid snapping during ${kind} and restores the original on cancellation`, () => {
    const roll = mountSnapRoll({ objectSnapTimes: objects });
    roll.pointer('pointerdown', pressX);
    roll.pointer('pointermove', moveX);
    roll.clickSnapToggle();
    roll.seek(1250);
    roll.expectGuide(null);
    expect(roll.note()[field]).toBe(snapped - 12 + 250);
    roll.pointer('pointercancel', moveX);
    expect(roll.note()[field]).toBe(initial);
  });
}

it('preserves both object guides on pointerleave during move and resize', () => {
  const { pointer, expectGuide } = mountSnapRoll();
  for (const [pressX, guideX] of [[280, 250], [348, 350]]) {
    pointer('pointerdown', pressX);
    pointer('pointerout', 1001); // React derives onPointerLeave from pointerout.
    expectGuide(guideX);
    pointer('pointerup', 1001);
    expectGuide(null);
  }
});

it('clears object guides when Delete removes the actively dragged note', () => {
  for (const [pressX, moveX, expectedAfterDelete] of [
    [280, 532, null],
    [348, 502, 506], // cursor stays 4px from x=506 over empty space -> normal hover snap preview
  ] as const) {
    const { pointer, expectGuide, pressKey, notes } = mountSnapRoll();
    pointer('pointerdown', pressX);
    pointer('pointermove', moveX);
    expectGuide(506);
    pressKey('Delete');
    expect(notes()).toHaveLength(0);
    expectGuide(expectedAfterDelete);
    // Leaving the canvas clears any hover preview, proving the drag itself was cancelled.
    pointer('pointerout', 1001);
    expectGuide(null);
    pointer('pointerup', 1001);
    expect(notes()).toHaveLength(0);
  }
});

it('does not show a misaligned resize snap guide beyond MAX_MIDI_LENGTH_MS', () => {
  const { pointer, expectGuide, note } = mountSnapRoll({
    note: { time: 500, length: 59900, pitch: 60, velocity: 0.8 },
    visibleRange: { start: 59500, end: 61500 },
    currentTime: 60500,
    objectSnapTimes: [60700],
  });
  // At 2 ms/px, visible 59500..61500 -> note tail 60400ms is at x=450, object 60700ms is at x=600.
  pointer('pointerdown', 448);
  pointer('pointermove', 600);
  expect(note().length).toBe(60000);
  expectGuide(null);
  pointer('pointerup', 600);
});

it('recomputes drag snap guide immediately when toggling snap off/on or zooming mid-drag', () => {
  const toggleRoll = mountSnapRoll();
  toggleRoll.pointer('pointerdown', 280);
  toggleRoll.pointer('pointermove', 532);
  toggleRoll.expectGuide(506);
  toggleRoll.clickSnapToggle(); // off
  toggleRoll.expectGuide(null);
  toggleRoll.clickSnapToggle(); // on again without moving pointer
  toggleRoll.expectGuide(506);
  toggleRoll.pointer('pointerup', 532);

  // Note at 500ms, object at 520ms: at 2ms/px distance is 10px (<= 20px threshold).
  // Zooming to 0.5ms/px (250..750 centered at 500ms) makes distance 40px (> 20px threshold).
  const zoomRoll = mountSnapRoll({
    currentTime: 500,
    visibleRange: { start: -500, end: 1500 },
    objectSnapTimes: [520],
  });
  zoomRoll.pointer('pointerdown', 530); // note at 500ms is at x=500, grab offset +30px
  zoomRoll.expectGuide(510);
  zoomRoll.zoomTo({ start: 250, end: 750 }, 2);
  zoomRoll.expectGuide(null);
  zoomRoll.pointer('pointerup', 530);
});

it('P2-06 moves the log high-pass by 5 Hz for every arrow from 20 Hz', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const div = document.createElement('div');
  const root = createRoot(div);
  let mix = RAW_MIDI_MIX;
  try {
    for (const [key, expected] of [['ArrowRight', 25], ['ArrowUp', 30], ['ArrowDown', 25], ['ArrowLeft', 20]] as const) {
      act(() => root.render(createElement(MidiMixerPopover, {
        channelId: 'ch', channelName: 'lead', timbreLabel: 'piano', mix,
        onChange: update => { mix = update(mix); },
      })));
      const slider = div.querySelector('input[aria-label*="高通"]')!;
      act(() => { slider.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      expect(mix.highPassHz).toBe(expected);
    }
  } finally { act(() => root.unmount()); }
});

it('expands advanced pro controls and steps log reverb damping slider', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const div = document.createElement('div');
  const root = createRoot(div);
  let mix = { ...RAW_MIDI_MIX, reverbMix: 0.2 };
  const render = () => {
    act(() => root.render(createElement(MidiMixerPopover, {
      channelId: 'ch', channelName: 'lead', timbreLabel: 'piano', mix,
      onChange: update => { mix = update(mix); },
    })));
  };
  try {
    render();
    const toggle = div.querySelector<HTMLButtonElement>('[data-testid="midi-mixer-advanced-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    act(() => { toggle.click(); });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    const dampSlider = div.querySelector('input[aria-label="混响阻尼"]')!;
    act(() => { dampSlider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
    render();
    expect(mix.reverbDampHz).toBe(4450);
    expect(mix.preset).toBe('custom');
  } finally { act(() => root.unmount()); }
});

it.each(['projectId', 'midiKey', 'channel', 'serial'])('P1-05 blocks same-tick drops and loses ownership on %s change', async change => {
  const lock = { serial: 0, busy: false };
  const state = { projectId: 'a', midiKey: 'a:main', channelIds: ['lead'] };
  const start = () => beginCustomTimbreImport(lock, 'lead', () => state);
  const request = start()!;
  expect(start()).toBeNull();
  expect(request.owns()).toBe(true);
  await Promise.resolve();
  if (change === 'channel') state.channelIds = [];
  else if (change === 'serial') lock.serial++;
  else state[change as 'midiKey' | 'projectId'] = 'b';
  expect(request.owns()).toBe(false);
  request.finish();
  if (change === 'channel') expect(start()).toBeNull();
});

it('toggles object-timeline snap and creates a note directly on empty click even while a note is selected', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.removeItem('hsb.midi.objectSnapEnabled');
  const origSetPointerCapture = HTMLElement.prototype.setPointerCapture;
  HTMLElement.prototype.setPointerCapture = vi.fn();

  let track: MidiTrack = addNote(DEFAULT_MIDI_TRACK, { time: 500, length: 200, pitch: 60, velocity: 0.8 });
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root = createRoot(div);

  const renderRoll = () => {
    act(() =>
      root.render(
        createElement(MidiPianoRoll, {
          open: true,
          active: true,
          track,
          onTrackChange: (updater) => {
            track = updater(track);
          },
          onClose: () => {},
          samplerStatus: {
            timbre: 'piano',
            effectiveTimbre: 'piano',
            state: 'ready',
            loadedCount: 1,
            totalCount: 1,
            message: null,
          },
          onAudition: () => ({ release: () => {} }),
          getVisibleRange: () => ({ start: 0, end: 2000 }),
          getCurrentTime: () => 1000,
          isPlaying: () => false,
          subscribeClock: () => () => {},
          viewRev: 1,
          getGridTicks: () => [],
          getObjectSnapTimes: () => [1012],
          snapTime: (t) => Math.round(t / 125) * 125,
          getDefaultNoteLength: () => 125,
        }),
      ),
    );
  };

  try {
    renderRoll();
    const snapBtn = div.querySelector<HTMLButtonElement>('[data-testid="midi-object-snap-btn"]')!;
    expect(snapBtn.getAttribute('aria-pressed')).toBe('false');
    act(() => {
      snapBtn.click();
    });
    expect(snapBtn.getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('hsb.midi.objectSnapEnabled')).toBe('1');

    const gridCanvas = div.querySelector<HTMLCanvasElement>('.editor-midi-grid-canvas')!;
    gridCanvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1000, height: 400, right: 1000, bottom: 400, x: 0, y: 0, toJSON: () => ({}) });

    // Select existing note at time=500ms => x = 250px, pitch=60 (C4)
    // scrollTop starts at (108 - 72) * 20 = 720, pitch 60 top = (108 - 60) * 20 - 720 = 240
    act(() => {
      gridCanvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 280, clientY: 250, pointerId: 1 }));
    });
    act(() => {
      gridCanvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 280, clientY: 250, pointerId: 1 }));
    });
    renderRoll();

    // Now click empty space near object snap time 1012ms (at 1004ms => x = 502px, pitch row y = 100px)
    const countBefore = track.notes.length;
    act(() => {
      gridCanvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 502, clientY: 100, pointerId: 2 }));
    });
    act(() => {
      gridCanvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 502, clientY: 100, pointerId: 2 }));
    });
    renderRoll();

    expect(track.notes).toHaveLength(countBefore + 1);
    const created = track.notes[track.notes.length - 1];
    expect(created.time).toBe(1012);

    // Clicking empty space 5px left of existing note at (500ms, pitch 60) while snapped to 500ms
    // must select the existing note instead of creating an invisible overlapping duplicate
    const beforeDupCount = track.notes.length;
    // Re-point getObjectSnapTimes to include 500ms via updating the rendered prop
    act(() =>
      root.render(
        createElement(MidiPianoRoll, {
          open: true,
          active: true,
          track,
          onTrackChange: (updater) => {
            track = updater(track);
          },
          onClose: () => {},
          samplerStatus: {
            timbre: 'piano',
            effectiveTimbre: 'piano',
            state: 'ready',
            loadedCount: 1,
            totalCount: 1,
            message: null,
          },
          onAudition: () => ({ release: () => {} }),
          getVisibleRange: () => ({ start: 0, end: 2000 }),
          getCurrentTime: () => 1000,
          isPlaying: () => false,
          subscribeClock: () => () => {},
          viewRev: 2,
          getGridTicks: () => [],
          getObjectSnapTimes: () => [500, 1012],
          snapTime: (t) => Math.round(t / 125) * 125,
          getDefaultNoteLength: () => 125,
        }),
      ),
    );
    act(() => {
      gridCanvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 245, clientY: 250, pointerId: 3 }));
    });
    act(() => {
      gridCanvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 245, clientY: 250, pointerId: 3 }));
    });
    expect(track.notes).toHaveLength(beforeDupCount);
  } finally {
    act(() => root.unmount());
    div.remove();
    localStorage.removeItem('hsb.midi.objectSnapEnabled');
    if (origSetPointerCapture) {
      HTMLElement.prototype.setPointerCapture = origSetPointerCapture;
    } else {
      delete (HTMLElement.prototype as { setPointerCapture?: unknown }).setPointerCapture;
    }
  }
});
