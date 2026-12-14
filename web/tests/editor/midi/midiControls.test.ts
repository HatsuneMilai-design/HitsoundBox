// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MidiMixerPopover } from '@/editor/midi/MidiMixerPopover';
import { RAW_MIDI_MIX } from '@/editor/midi/midiMixer';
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
