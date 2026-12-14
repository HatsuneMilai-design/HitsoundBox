import { confirmDialog } from '../../components/ui/confirm-dialog';
import { deleteSynthChannel, resolveMidiChannels, type MidiSynthChannel, type MidiTrack } from './midiTrack';

export async function confirmChannelDeletion(
  channel: MidiSynthChannel,
  latest: () => MidiTrack,
  update: (change: (track: MidiTrack) => MidiTrack) => void,
  clearSelection: () => void,
) {
  if (channel.notes.length && !await confirmDialog({
    tone: 'danger',
    description: `合成器「${channel.name}」包含 ${channel.notes.length} 个音符，确定删除吗？`,
  })) return;
  const isCurrent = (track: MidiTrack) => resolveMidiChannels(track).some(
    candidate => candidate.id === channel.id && candidate.notes === channel.notes,
  );
  if (!isCurrent(latest())) return;
  update(track => isCurrent(track) ? deleteSynthChannel(track, channel.id) : track);
  clearSelection();
}
