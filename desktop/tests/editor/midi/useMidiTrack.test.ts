import { act, createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useMidiTrack } from '@/editor/midi/useMidiTrack';
import { addCustomSynthChannel, addNote, cloneDefaultMidiTrack, type MidiTrack } from '@/editor/midi/midiTrack';
import * as store from '@shared/editor/midi/midiStore';

vi.mock('@shared/editor/midi/midiStore', async importOriginal => ({
  ...await importOriginal<typeof store>(), loadMidiTrack: vi.fn(), saveMidiTrack: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const note = (id: string) => ({ id, pitch: 60, velocity: 1, time: 500, length: 100 });
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function mountHook() {
  // The component renders null. React only needs an event target and its owner document.
  const doc = Object.assign(new EventTarget(), { nodeType: 9, activeElement: null });
  const container = Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: doc });
  vi.stubGlobal('window', { document: doc, HTMLIFrameElement: class {} });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(container as unknown as Element);
  let result!: ReturnType<typeof useMidiTrack>;
  const capture = (next: ReturnType<typeof useMidiTrack>) => { result = next; };
  function Probe({ id, onValue }: { id: string; onValue: (v: ReturnType<typeof useMidiTrack>) => void }) {
    const value = useMidiTrack(id);
    useLayoutEffect(() => { onValue(value); });
    return null;
  }
  cleanup = async () => { await act(async () => root.unmount()); };
  return {
    switchTo: async (id: string) => { await act(async () => root.render(createElement(Probe, { id, onValue: capture }))); },
    get current() { return result; },
  };
}

it('replays edits on load and retains dirty state through failed and superseded writes', async () => {
  const load = deferred<MidiTrack>();
  vi.mocked(store.loadMidiTrack).mockReturnValue(load.promise);
  const hook = mountHook();
  await hook.switchTo('A');
  expect(hook.current[3].loading).toBe(true);
  act(() => hook.current[1](track => addNote(track, note('new'))));
  await act(async () => load.resolve(addNote(cloneDefaultMidiTrack(), note('old'))));
  expect(hook.current[0].notes.map(n => n.id).sort()).toEqual(['new', 'old']);
  vi.mocked(store.saveMidiTrack).mockRejectedValueOnce(new Error('quota'));
  await act(async () => { expect(await hook.current[2]()).toBe(false); });
  expect(hook.current[3]).toEqual({ dirty: true, loading: false, saveError: 'quota' });
  const write = deferred<void>();
  vi.mocked(store.saveMidiTrack).mockReturnValueOnce(write.promise);
  let flushing!: Promise<boolean>;
  await act(async () => { flushing = hook.current[2](); });
  act(() => hook.current[1](track => addNote(track, note('later'))));
  await act(async () => { write.resolve(); await flushing; });
  expect(hook.current[3].dirty).toBe(true);
  await act(async () => { expect(await hook.current[2]()).toBe(true); });
  expect(hook.current[3].dirty).toBe(false);
});

it('finishes a loading A and its edits before B and the next A load', async () => {
  const first = deferred<MidiTrack>();
  const disk = new Map<string, MidiTrack>();
  vi.mocked(store.loadMidiTrack).mockReturnValueOnce(first.promise).mockImplementation(async k => disk.get(k) ?? null);
  vi.mocked(store.saveMidiTrack).mockImplementation(async (k, v) => { disk.set(k, v); });
  const hook = mountHook();
  await hook.switchTo('A');
  act(() => hook.current[1](track => addNote(track, note('a'))));
  await hook.switchTo('B');
  act(() => hook.current[1](track => addNote(track, note('b'))));
  await hook.switchTo('A');
  await act(async () => first.resolve(addNote(cloneDefaultMidiTrack(), note('saved'))));
  expect(hook.current[0].notes.map(n => n.id).sort()).toEqual(['a', 'saved']);
  expect(disk.get('B')?.notes.map(n => n.id)).toEqual(['b']);
});

it('P1-03 keeps unsaved custom audio mounted through final flush', async () => {
  const hook = mountHook();
  await hook.switchTo('A');
  const sample = { id: 'cs_unsaved', name: 'sound', source: 'local' as const, rootNote: 60 };
  await store.saveCustomMidiSample({ ...sample, mime: 'audio/wav', bytes: Uint8Array.of(1) });
  act(() => hook.current[1](track => addCustomSynthChannel(track, sample)));
  expect(await store.pruneUnreferencedCustomMidiSamples()).toBe(0);
  const write = deferred<void>();
  vi.mocked(store.saveMidiTrack).mockReturnValueOnce(write.promise);
  await hook.switchTo('B');
  expect(await store.pruneUnreferencedCustomMidiSamples()).toBe(0);
  await act(async () => write.resolve());
  expect(await store.pruneUnreferencedCustomMidiSamples()).toBe(1);
});
