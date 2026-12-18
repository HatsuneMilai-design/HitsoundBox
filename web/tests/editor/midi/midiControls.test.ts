// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MidiMixerPopover } from '@/editor/midi/MidiMixerPopover';
import { MidiPianoRoll } from '@/editor/midi/MidiPianoRoll';
import { RAW_MIDI_MIX } from '@/editor/midi/midiMixer';
import { DEFAULT_MIDI_TRACK, addNote, type MidiTrack } from '@/editor/midi/midiTrack';
import { beginCustomTimbreImport } from '@/editor/midi/customTimbre';

afterEach(() => vi.unstubAllGlobals());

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
