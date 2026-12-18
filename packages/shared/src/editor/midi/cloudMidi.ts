import {
  importCustomMidiSample, listMidiTrackKeys, loadCustomMidiSample, loadMidiTrackForBackup,
  midiTrackKey, pruneUnreferencedCustomMidiSamples, publishWithNewMidiTracks,
} from './midiStore';
import { collectReferencedCustomSampleIds, parseMidiTrack, type MidiTrack } from './midiTrack';

interface SampleInfo { id: string; name: string; mime: string }
export interface CloudMidiRefs {
  tracks: { id: string; sha: string }[];
  samples: (SampleInfo & { sha: string })[];
}
export interface RestoredMidi {
  tracks: { id: string; track: MidiTrack }[];
  samples: (SampleInfo & { blob: Blob })[];
}

export async function packCloudMidi(
  projectId: string, difficultyIds: readonly string[], add: (blob: Blob) => Promise<string>,
  encode: (track: MidiTrack) => Blob,
): Promise<CloudMidiRefs | undefined> {
  const keys = new Set(await listMidiTrackKeys());
  const refs: CloudMidiRefs = { tracks: [], samples: [] };
  const ids = new Set<string>();
  for (const id of difficultyIds) {
    const key = midiTrackKey(projectId, id);
    if (!key || !keys.has(key)) continue;
    const track = await loadMidiTrackForBackup(key);
    if (!track) throw new Error('本机 MIDI 轨道已变化，请重新保存');
    refs.tracks.push({ id, sha: await add(encode(track)) });
    for (const sampleId of collectReferencedCustomSampleIds(track)) ids.add(sampleId);
  }
  for (const id of ids) {
    const sample = await loadCustomMidiSample(id);
    if (!sample?.bytes.length) throw new Error('缺少 MIDI 自定义音色：' + id);
    const { name, mime, bytes } = sample;
    refs.samples.push({ id, name, mime, sha: await add(new Blob([bytes.slice()])) });
  }
  return refs.tracks.length ? refs : undefined;
}

/** All referenced sounds have to travel with the project, even when their IDs happen to exist locally. */
export async function unpackCloudMidi(
  refs: CloudMidiRefs, blobs: ReadonlyMap<string, Blob>, decode: (blob: Blob) => Promise<unknown>,
): Promise<RestoredMidi> {
  const tracks: RestoredMidi['tracks'] = [];
  const ids = new Set<string>();
  for (const { id, sha } of refs.tracks) {
    const raw = await decode(blobs.get(sha)!);
    const track = parseMidiTrack(raw);
    // New cloud records are written in the canonical persisted format. Do not silently trim a damaged track.
    if (JSON.stringify(track) !== JSON.stringify(raw)) throw new Error('云端 MIDI 轨道格式不对');
    tracks.push({ id, track });
    for (const sampleId of collectReferencedCustomSampleIds(track)) ids.add(sampleId);
  }
  if (refs.samples.length !== ids.size) throw new Error('MIDI 音色清单与轨道不匹配');
  const samples = refs.samples.map(({ id, name, mime, sha }) => {
    const blob = blobs.get(sha);
    if (!ids.has(id) || !blob?.size) throw new Error('MIDI 音色清单与轨道不匹配');
    return { id, name, mime, blob };
  });
  return { tracks, samples };
}

/** Reserve imported samples through publication, remapping local collisions exactly once per sample. */
export async function publishWithCloudMidi(
  projectId: string, midi: RestoredMidi | undefined, publish: () => Promise<void>, signal?: AbortSignal,
): Promise<void> {
  if (!midi) return publish();
  const reserved = new Set(midi.samples.map(sample => sample.id));
  const claims = new Map<string, Awaited<ReturnType<typeof importCustomMidiSample>>>();
  const created = new Set<string>();
  let committed = false;
  try {
    for (const { id, name, mime, blob } of midi.samples) {
      signal?.throwIfAborted();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const claim = await importCustomMidiSample({ id, name, mime, bytes }, reserved);
      claims.set(id, claim);
      reserved.add(claim.id);
      if (claim.created) created.add(claim.id);
    }
    const tracks = new Map<string, MidiTrack>();
    for (const { id, track } of midi.tracks) {
      signal?.throwIfAborted();
      const copy = parseMidiTrack(track);
      for (const { customSample } of copy.channels ?? []) {
        if (customSample) customSample.id = claims.get(customSample.id)!.id;
      }
      tracks.set(midiTrackKey(projectId, id)!, copy);
    }
    await publishWithNewMidiTracks(tracks, publish);
    committed = true;
  } finally {
    for (const claim of claims.values()) claim.release();
    if (!committed && created.size) await pruneUnreferencedCustomMidiSamples(undefined, created);
  }
}
