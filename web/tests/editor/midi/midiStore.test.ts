import { afterEach, expect, it, vi } from 'vitest';
import * as store from '@/editor/midi/midiStore';
import { DEFAULT_MIDI_TRACK, addCustomSynthChannel } from '@/editor/midi/midiTrack';

afterEach(() => { store.clearMidiMemoryStore(); vi.unstubAllGlobals(); });

it('copies, migrates, lists and deletes only exact project prefixes', async () => {
  await store.saveMidiTrack('alpha:main', DEFAULT_MIDI_TRACK);
  expect(await store.copyMidiTrack('alpha:main', 'alphabet:main')).toBe(true);
  expect(await store.migrateMidiTrackKey('alpha:main', 'alpha:easy')).toBe(true);
  expect(await store.migrateMidiTrackKey('alpha:easy', 'alpha:easy')).toBe(true);
  expect(await store.listMidiTrackKeys()).toEqual(['alpha:easy', 'alphabet:main']);
  await store.deleteMidiTracksByPrefix('alpha');
  expect(await store.listMidiTrackKeys()).toEqual(['alphabet:main']);
  expect(await store.copyMidiTrack('missing', 'other')).toBe(false);
});

it('serializes writes, rejects an aborted transaction and reads the latest memory copy', async () => {
  const writes: IDBTransaction[] = [];
  const transaction = vi.fn(() => {
    const tx = { objectStore: () => ({ put: vi.fn() }) } as unknown as IDBTransaction;
    writes.push(tx);
    return tx;
  });
  const open = vi.fn(() => {
    const req = { result: { transaction, close: vi.fn() }, onsuccess: () => {} };
    queueMicrotask(() => req.onsuccess());
    return req;
  });
  vi.stubGlobal('indexedDB', { open });
  const first = store.saveMidiTrack('k', DEFAULT_MIDI_TRACK);
  const second = store.saveMidiTrack('k', { ...DEFAULT_MIDI_TRACK, muted: true });
  const read = store.loadMidiTrack('k');
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  writes[0].oncomplete!.call(writes[0], new Event('complete'));
  await first;
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  const rejected = expect(second).rejects.toThrow();
  writes[1].onabort!.call(writes[1], new Event('abort'));
  await rejected;
  expect((await read)?.muted).toBe(true);
  expect(open).toHaveBeenCalledTimes(2);
  expect(await store.loadMidiTrack('k')).not.toBe(await read);
});

it('persists custom MIDI samples with byte isolation and prunes only unreferenced samples', async () => {
  const sampleA = { id: 'cs_keep', bytes: Uint8Array.of(1, 2, 3), mime: 'audio/wav', name: 'keep' };
  const sampleB = { id: 'cs_drop', bytes: Uint8Array.of(4, 5, 6), mime: 'audio/ogg', name: 'drop' };
  await store.saveCustomMidiSample(sampleA);
  await store.saveCustomMidiSample(sampleB);

  sampleA.bytes[0] = 99;
  const loadedA = await store.loadCustomMidiSample('cs_keep');
  expect(loadedA?.bytes).toEqual(Uint8Array.of(1, 2, 3));

  const trackShared = addCustomSynthChannel(DEFAULT_MIDI_TRACK, {
    id: 'cs_keep',
    name: 'keep',
    source: 'local',
    rootNote: 60,
  });
  const trackDrop = addCustomSynthChannel(DEFAULT_MIDI_TRACK, {
    id: 'cs_drop',
    name: 'drop',
    source: 'local',
    rootNote: 64,
  });

  await store.saveMidiTrack('proj:d1', trackShared);
  await store.saveMidiTrack('proj:d2', trackShared);
  await store.saveMidiTrack('proj:d3', trackDrop);

  // Deleting d1 keeps cs_keep because d2 still uses it
  await store.deleteMidiTrack('proj:d1');
  expect(await store.loadCustomMidiSample('cs_keep')).not.toBeNull();
  expect(await store.loadCustomMidiSample('cs_drop')).not.toBeNull();

  // Deleting d3 removes cs_drop because no track references it anymore
  await store.deleteMidiTrack('proj:d3');
  expect(await store.loadCustomMidiSample('cs_keep')).not.toBeNull();
  expect(await store.loadCustomMidiSample('cs_drop')).toBeNull();
});

const sample = { id: 'cs_pending', bytes: Uint8Array.of(9), name: 'pending', mime: 'audio/wav' };

it('P1-03 retains in-flight samples until the last editor releases them', async () => {
  await store.saveCustomMidiSample(sample);
  const first = store.retainCustomSample(sample.id);
  const last = store.retainCustomSample(sample.id);
  first(); first();
  expect(await store.pruneUnreferencedCustomMidiSamples()).toBe(0);
  expect(await store.loadCustomMidiSample(sample.id)).toEqual(sample);
  last();
  expect(await store.pruneUnreferencedCustomMidiSamples()).toBe(1);
});

function installDb(failure: 'read' | 'delete' | 'none') {
  const remove = vi.fn();
  function request(result: unknown, fail = false) {
    const req = { result, onsuccess: () => {}, onerror: () => {} };
    queueMicrotask(() => fail ? req.onerror() : req.onsuccess());
    return req;
  }
  const db = {
    close: vi.fn(), objectStoreNames: { contains: () => true },
    transaction: (name: string) => {
      const tx = { oncomplete: () => {}, onabort: () => {}, objectStore: () => ({
        getAllKeys: () => request(name === 'tracks' ? ['old:main'] : [sample.id]),
        get: () => request(name === 'tracks' ? DEFAULT_MIDI_TRACK : sample, failure === 'read'),
        put: () => queueMicrotask(() => tx.oncomplete()),
        delete: () => {
          remove();
          queueMicrotask(() => failure === 'delete' ? tx.onabort() : tx.oncomplete());
        },
      }) };
      return tx;
    },
  };
  vi.stubGlobal('indexedDB', { open: () => request(db) });
  return remove;
}

it.each(['read', 'delete'] as const)('P1-03 fails closed on IndexedDB %s error', async failure => {
  const remove = installDb(failure);
  expect(await store.pruneUnreferencedCustomMidiSamples()).toBe(0);
  expect(remove).toHaveBeenCalledTimes(failure === 'read' ? 0 : 1);
});

it('P2-09 does not retain persisted raw bytes in the memory fallback', async () => {
  installDb('none');
  await store.saveCustomMidiSample(sample);
  expect(await store.loadCustomMidiSample(sample.id)).toEqual(sample);
  vi.unstubAllGlobals();
  expect(await store.loadCustomMidiSample(sample.id)).toBeNull();
});
