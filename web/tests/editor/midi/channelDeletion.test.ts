import { expect, it, vi } from 'vitest';
import { confirmChannelDeletion } from '@shared/editor/midi/confirmChannelDeletion';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type { MidiTrack, MidiSynthChannel } from '@/editor/midi/midiTrack';

it.each(['deleted', 'replaced', 'unchanged'])('rechecks a %s channel after confirmation', async mode => {
  const answer = Promise.withResolvers<boolean>();
  vi.spyOn(await import('@shared/components/ui/confirm-dialog'), 'confirmDialog').mockReturnValueOnce(answer.promise);
  const channel = { id: 'a', name: 'Piano', notes: [{}] } as MidiSynthChannel;
  const track = { channels: [channel] } as MidiTrack;
  const update = vi.fn();
  const clear = vi.fn();
  const done = confirmChannelDeletion(channel, () => track, update, clear);
  expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger' }));
  expect(update).not.toHaveBeenCalled();
  if (mode === 'deleted') track.channels = [];
  if (mode === 'replaced') track.channels = [{ ...channel, notes: [] }];
  answer.resolve(true);
  await done;
  expect(update).toHaveBeenCalledTimes(mode === 'unchanged' ? 1 : 0);
  expect(clear).toHaveBeenCalledTimes(mode === 'unchanged' ? 1 : 0);
});
