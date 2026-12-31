import { getAudioBlob } from '../../lib/audioCache';
import {
  importCustomMidiSample, listMidiTrackKeys, loadCustomMidiSample, loadMidiTrackForBackup,
  midiTrackKey, pruneUnreferencedCustomMidiSamples, publishWithNewMidiTracks,
  type StoredCustomMidiSample,
} from './midiStore';
import {
  collectReferencedCustomSampleIds, parseMidiTrack, resolveMidiChannels,
  type MidiCustomSample, type MidiTrack,
} from './midiTrack';

const STABLE_INDEX_PREFIX = '__stable__/';
const STABLE_BASE_URL = '/samples/official/v2';
const MAX_LIBRARY_CUSTOM_SAMPLE_BYTES = 25 * 1024 * 1024;

function entryKeyToFetchUrl(key: string): string | null {
  const sep = key.indexOf('|');
  if (sep < 0) return null;
  const baseUrl = key.slice(0, sep);
  const path = key.slice(sep + 1);
  const localBase = /^\/(?:community\/\d+|sounds|sounds-extra|samples(?:\/[\w.-]+)*)$/;
  const dotSegment = (value: string) => value.split('/').some((segment) => segment === '..' || segment === '.');
  if (!path || dotSegment(baseUrl) || baseUrl.includes('://') || (baseUrl && !localBase.test(baseUrl))) return null;
  // eslint-disable-next-line no-control-regex
  if (dotSegment(path) || /[\u0000-\u001f\u007f]/.test(path)) return null;
  if ((!baseUrl || baseUrl === '/sounds') && path.startsWith('__extra__/')) {
    return '/sounds-extra/' + path.slice('__extra__/'.length).split('/').map(encodeURIComponent).join('/');
  }
  if (baseUrl) return baseUrl + '/' + path.split('/').map(encodeURIComponent).join('/');
  if (path.startsWith(STABLE_INDEX_PREFIX)) {
    return STABLE_BASE_URL + '/' + path.slice(STABLE_INDEX_PREFIX.length).split('/').map(encodeURIComponent).join('/');
  }
  return '/sounds/' + path.split('/').map(encodeURIComponent).join('/');
}

async function loadLibraryCustomSampleFallback(ref: MidiCustomSample): Promise<StoredCustomMidiSample | null> {
  if (ref.source !== 'library' || !ref.entryKey) return null;
  const url = entryKeyToFetchUrl(ref.entryKey);
  if (!url) return null;
  try {
    const blob = await getAudioBlob(url, { maxBytes: MAX_LIBRARY_CUSTOM_SAMPLE_BYTES });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!bytes.length) return null;
    return {
      id: ref.id,
      name: ref.name,
      mime: blob.type || ref.mime || 'audio/wav',
      bytes,
    };
  } catch {
    return null;
  }
}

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
  const libraryRefs = new Map<string, MidiCustomSample>();
  for (const id of difficultyIds) {
    const key = midiTrackKey(projectId, id);
    if (!key || !keys.has(key)) continue;
    const track = await loadMidiTrackForBackup(key);
    if (!track) throw new Error('本机 MIDI 轨道已变化，请重新保存');
    refs.tracks.push({ id, sha: await add(encode(track)) });
    for (const sampleId of collectReferencedCustomSampleIds(track)) ids.add(sampleId);
    for (const ch of resolveMidiChannels(track)) {
      if (ch.timbre === 'custom' && ch.customSample?.source === 'library' && ch.customSample.entryKey && !libraryRefs.has(ch.customSample.id)) {
        libraryRefs.set(ch.customSample.id, ch.customSample);
      }
    }
  }
  for (const id of ids) {
    let sample = await loadCustomMidiSample(id);
    if (!sample?.bytes.length) {
      const ref = libraryRefs.get(id);
      if (ref) sample = await loadLibraryCustomSampleFallback(ref);
    }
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
export interface CommittedMidiSnapshot {
  midiTracks: Record<string, MidiTrack>;
  midiSamples: StoredCustomMidiSample[];
}

export async function publishWithCloudMidi(
  projectId: string, midi: RestoredMidi | undefined, publish: (committed?: CommittedMidiSnapshot) => Promise<void>, signal?: AbortSignal,
): Promise<void> {
  if (!midi) return publish({ midiTracks: {}, midiSamples: [] });
  const reserved = new Set(midi.samples.map(sample => sample.id));
  const claims = new Map<string, Awaited<ReturnType<typeof importCustomMidiSample>>>();
  const created = new Set<string>();
  const committedSamples: StoredCustomMidiSample[] = [];
  const seenSamples = new Set<string>();
  let committed = false;
  try {
    for (const { id, name, mime, blob } of midi.samples) {
      signal?.throwIfAborted();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const claim = await importCustomMidiSample({ id, name, mime, bytes }, reserved);
      claims.set(id, claim);
      reserved.add(claim.id);
      if (claim.created) created.add(claim.id);
      if (!seenSamples.has(claim.id)) {
        seenSamples.add(claim.id);
        committedSamples.push({ id: claim.id, name, mime, bytes: bytes.slice() });
      }
    }
    const tracks = new Map<string, MidiTrack>();
    const committedTracks: Record<string, MidiTrack> = {};
    for (const { id, track } of midi.tracks) {
      signal?.throwIfAborted();
      const copy = parseMidiTrack(track);
      for (const { customSample } of copy.channels ?? []) {
        if (customSample) customSample.id = claims.get(customSample.id)!.id;
      }
      tracks.set(midiTrackKey(projectId, id)!, copy);
      committedTracks[id] = structuredClone(copy);
    }
    const committedSnapshot: CommittedMidiSnapshot = { midiTracks: committedTracks, midiSamples: committedSamples };
    await publishWithNewMidiTracks(tracks, () => publish(committedSnapshot));
    committed = true;
  } finally {
    for (const claim of claims.values()) claim.release();
    if (!committed && created.size) await pruneUnreferencedCustomMidiSamples(undefined, created);
  }
}
