import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { packCloudMidi } from '@/editor/midi/cloudMidi';
import { clearMidiMemoryStore, midiTrackKey, saveMidiTrack } from '@/editor/midi/midiStore';
import { addCustomSynthChannel, DEFAULT_MIDI_TRACK } from '@/editor/midi/midiTrack';

const cacheMock = vi.hoisted(() => ({
  getAudioBlob: vi.fn(),
}));

vi.mock('../../../../packages/shared/src/lib/audioCache', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../packages/shared/src/lib/audioCache')>(),
  getAudioBlob: cacheMock.getAudioBlob,
}));

describe('packCloudMidi library custom sample entryKey fallback', () => {
  beforeEach(() => {
    clearMidiMemoryStore();
    cacheMock.getAudioBlob.mockReset();
  });

  afterEach(() => {
    clearMidiMemoryStore();
  });

  it.each([
    ['/community/7|synths/bell.wav', '/community/7/synths/bell.wav'],
    ['/community/42|__extra__/kick.wav', '/community/42/__extra__/kick.wav'],
    ['/samples/kit|__extra__/kick 1.wav', '/samples/kit/__extra__/kick%201.wav'],
    ['|__extra__/kick.wav', '/sounds-extra/kick.wav'],
    ['/sounds|__extra__/kick.wav', '/sounds-extra/kick.wav'],
  ])('fetches missing library sample %s from %s', async (entryKey, expectedUrl) => {
    const track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, {
      id: 'cs_lib_1',
      name: 'Bell',
      source: 'library',
      entryKey,
      rootNote: 60,
      mime: 'audio/wav',
    });
    const key = midiTrackKey('proj1', 'main')!;
    await saveMidiTrack(key, track);

    const payload = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    cacheMock.getAudioBlob.mockResolvedValue(new Blob([payload], { type: 'audio/wav' }));

    const blobs = new Map<string, Blob>();
    let seq = 0;
    const refs = await packCloudMidi(
      'proj1',
      ['main'],
      async (blob) => {
        const sha = `sha-${++seq}`;
        blobs.set(sha, blob);
        return sha;
      },
      (t) => new Blob([JSON.stringify(t)], { type: 'application/json' }),
    );

    expect(cacheMock.getAudioBlob).toHaveBeenCalledWith(
      expectedUrl,
      expect.objectContaining({ maxBytes: expect.any(Number) }),
    );
    expect(refs?.samples).toHaveLength(1);
    expect(refs?.samples[0]).toMatchObject({
      id: 'cs_lib_1',
      name: 'Bell',
      mime: 'audio/wav',
    });
    const packedBlob = blobs.get(refs!.samples[0].sha)!;
    expect(new Uint8Array(await packedBlob.arrayBuffer())).toEqual(payload);
  });

  it('still throws for missing local custom sample without library entryKey', async () => {
    const track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, {
      id: 'cs_local_1',
      name: 'LocalSynth',
      source: 'local',
      rootNote: 60,
      mime: 'audio/wav',
    });
    await saveMidiTrack(midiTrackKey('proj2', 'main')!, track);

    await expect(
      packCloudMidi(
        'proj2',
        ['main'],
        async () => 'sha-1',
        (t) => new Blob([JSON.stringify(t)], { type: 'application/json' }),
      ),
    ).rejects.toThrow('缺少 MIDI 自定义音色：cs_local_1');
    expect(cacheMock.getAudioBlob).not.toHaveBeenCalled();
  });
});
