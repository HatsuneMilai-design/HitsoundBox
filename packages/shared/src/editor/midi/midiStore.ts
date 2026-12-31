import {
  CUSTOM_SAMPLE_ID_RE,
  createCustomSampleId,
  collectReferencedCustomSampleIds,
  parseMidiTrack,
  type MidiTrack,
} from './midiTrack';

export const MIDI_DB_NAME = 'hsb-editor-midi';
export const MIDI_DB_VERSION = 2;
export const MIDI_STORE_NAME = 'tracks';
export const CUSTOM_SAMPLE_STORE_NAME = 'customSamples';

export interface StoredCustomMidiSample {
  id: string;
  bytes: Uint8Array;
  mime: string;
  name: string;
}

const memoryFallback = new Map<string, MidiTrack>();
const customSampleMemory = new Map<string, StoredCustomMidiSample>();
// IndexedDB owns persisted bytes. Only the DB-less fallback needs a bounded copy.
const MAX_FALLBACK_BYTES = 64 * 1024 * 1024;
const retained = new Map<string, number>();
let referenceRevision = 0;

export function retainCustomSample(id: string): () => void {
  retained.set(id, (retained.get(id) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = retained.get(id) ?? 0;
    if (count <= 1) retained.delete(id);
    else retained.set(id, count - 1);
  };
}

/** Build the storage key for a project and difficulty pair. */
export function midiTrackKey(
  projectId: string | null | undefined,
  difficultyId?: string | null,
): string | null {
  if (!projectId) return null;
  return `${projectId}:${difficultyId || 'main'}`;
}

/** Clear the in-memory fallback store (for isolated unit tests). */
export function clearMidiMemoryStore(): void {
  memoryFallback.clear();
  unsynced.clear();
  customSampleMemory.clear();
  retained.clear();
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openMidiDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(MIDI_DB_NAME, MIDI_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MIDI_STORE_NAME)) {
        db.createObjectStore(MIDI_STORE_NAME);
      }
      if (!db.objectStoreNames.contains(CUSTOM_SAMPLE_STORE_NAME)) {
        db.createObjectStore(CUSTOM_SAMPLE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('无法打开 MIDI 本地数据库'));
  });
}

const unsynced = new Set<string>();
const pending = new Map<string, Promise<void>>();

function serialize<T>(keys: string[], operation: () => Promise<T>): Promise<T> {
  const result = Promise.all(keys.map(key => pending.get(key))).then(operation);
  const done = result.then(() => {}, () => {}).then(() => {
    for (const key of keys) if (pending.get(key) === done) pending.delete(key);
  });
  for (const key of keys) pending.set(key, done);
  return result;
}

async function readStore<T>(
  request: (store: IDBObjectStore) => IDBRequest<T>,
  storeName: string = MIDI_STORE_NAME,
): Promise<T> {
  const db = await openMidiDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = request(tx.objectStore(storeName));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('读取 MIDI 数据库失败'));
      tx.onabort = () => reject(tx.error ?? new Error('读取 MIDI 数据库中止'));
    });
  } finally { db.close(); }
}

async function writeStore(
  change: (store: IDBObjectStore) => void,
  storeName: string = MIDI_STORE_NAME,
): Promise<void> {
  const db = await openMidiDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('写入 MIDI 数据库失败'));
      change(tx.objectStore(storeName));
    });
  } finally { db.close(); }
}

async function readTrack(key: string): Promise<MidiTrack | null> {
  if (hasIndexedDb() && !unsynced.has(key)) {
    try {
      const raw = await readStore(store => store.get(key));
      if (raw != null) memoryFallback.set(key, parseMidiTrack(raw));
    } catch { /* Serve the most recent known copy when storage is unavailable. */ }
  }
  const track = memoryFallback.get(key);
  return track ? parseMidiTrack(track) : null;
}

async function writeTrack(key: string, track: MidiTrack): Promise<void> {
  referenceRevision++;
  memoryFallback.set(key, track);
  unsynced.add(key);
  if (!hasIndexedDb()) return;
  await writeStore(store => store.put(track, key));
  unsynced.delete(key);
}

async function removeTrack(key: string): Promise<void> {
  if (hasIndexedDb()) await writeStore(store => store.delete(key));
  memoryFallback.delete(key);
  unsynced.delete(key);
}

export function loadMidiTrack(key: string): Promise<MidiTrack | null> {
  return serialize([key], () => readTrack(key));
}

/** A failed read must never look like an empty track when creating a backup. */
async function readTrackStrict(key: string): Promise<MidiTrack | null> {
  const raw = hasIndexedDb() && !unsynced.has(key)
    ? await readStore(store => store.get(key)) : memoryFallback.get(key);
  if (raw == null) return null;
  if (raw.version !== 1 || !Array.isArray(raw.notes)) throw new Error('本机 MIDI 轨道格式不对');
  return parseMidiTrack(raw);
}

export function loadMidiTrackForBackup(key: string): Promise<MidiTrack | null> {
  return serialize([key], () => readTrackStrict(key));
}

/** Publish the project only after inserting all its tracks. Never overwrite a concurrent local edit. */
export function publishWithNewMidiTracks(tracks: ReadonlyMap<string, MidiTrack>, publish: () => Promise<void>): Promise<void> {
  const keys = [...tracks.keys()];
  return serialize(keys, async () => {
    if (keys.some(key => memoryFallback.has(key))) throw new Error('目标工程已有本机 MIDI 轨道');
    if (hasIndexedDb()) await writeStore(store => {
      for (const [key, track] of tracks) store.add(track, key);
    });
    referenceRevision++;
    if (!hasIndexedDb()) for (const [key, track] of tracks) memoryFallback.set(key, track);
    try {
      await publish();
    } catch (error) {
      if (hasIndexedDb()) await writeStore(store => { for (const key of keys) store.delete(key); });
      for (const key of keys) memoryFallback.delete(key);
      throw error;
    }
  });
}

export function saveMidiTrack(key: string, track: MidiTrack): Promise<void> {
  const snapshot = parseMidiTrack(track);
  return serialize([key], () => writeTrack(key, snapshot));
}

export async function deleteMidiTrack(key: string): Promise<void> {
  await serialize([key], () => removeTrack(key));
  await pruneUnreferencedCustomMidiSamples().catch(() => 0);
}

export async function listMidiTrackKeys(): Promise<string[]> {
  await Promise.all(pending.values());
  const keys = new Set(memoryFallback.keys());
  if (hasIndexedDb()) {
    for (const key of await readStore(store => store.getAllKeys())) {
      if (typeof key === 'string') keys.add(key);
    }
  }
  return [...keys].sort();
}

export async function deleteMidiTracksByPrefix(projectId: string, prune = true): Promise<void> {
  const keys = await listMidiTrackKeys();
  await Promise.all(keys.filter(key => key.startsWith(projectId + ':')).map((key) => serialize([key], () => removeTrack(key))));
  if (prune) await pruneUnreferencedCustomMidiSamples().catch(() => 0);
}

function cloneStoredSample(sample: StoredCustomMidiSample): StoredCustomMidiSample {
  return {
    id: sample.id,
    bytes: new Uint8Array(sample.bytes),
    mime: sample.mime,
    name: sample.name,
  };
}

function normalizeStoredSample(raw: unknown): StoredCustomMidiSample | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !CUSTOM_SAMPLE_ID_RE.test(obj.id)) return null;
  const rawBytes = obj.bytes;
  let bytes: Uint8Array | null = null;
  if (rawBytes instanceof Uint8Array) {
    bytes = new Uint8Array(rawBytes);
  } else if (rawBytes instanceof ArrayBuffer) {
    bytes = new Uint8Array(rawBytes);
  } else if (ArrayBuffer.isView(rawBytes)) {
    bytes = new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength).slice();
  }
  if (!bytes || bytes.byteLength === 0) return null;
  const mime = typeof obj.mime === 'string' && obj.mime.trim() ? obj.mime.trim().slice(0, 128) : 'audio/wav';
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 64) : obj.id;
  return { id: obj.id, bytes, mime, name };
}

function customPendingKey(id: string): string {
  return `custom:${id}`;
}

async function storeSample(sample: StoredCustomMidiSample, insertOnly = false) {
  referenceRevision++;
  if (hasIndexedDb()) {
    await writeStore(store => insertOnly ? store.add(sample, sample.id) : store.put(sample, sample.id),
      CUSTOM_SAMPLE_STORE_NAME);
    customSampleMemory.delete(sample.id);
    return;
  }
  let total = sample.bytes.byteLength;
  for (const previous of customSampleMemory.values()) {
    if (previous.id !== sample.id) total += previous.bytes.byteLength;
  }
  if (total > MAX_FALLBACK_BYTES) throw new Error('自定义音色内存已满，请启用本地数据库');
  customSampleMemory.set(sample.id, sample);
}

export function saveCustomMidiSample(sample: StoredCustomMidiSample): Promise<void> {
  if (!CUSTOM_SAMPLE_ID_RE.test(sample.id)) return Promise.reject(new Error('自定义音色样本 ID 非法'));
  const snapshot = cloneStoredSample(sample);
  return serialize([customPendingKey(snapshot.id)], () => storeSample(snapshot));
}

async function readSample(id: string): Promise<StoredCustomMidiSample | null> {
  if (hasIndexedDb()) {
    const raw = await readStore(store => store.get(id), CUSTOM_SAMPLE_STORE_NAME);
    if (raw != null) {
      const sample = normalizeStoredSample(raw);
      if (!sample || sample.id !== id) throw new Error('自定义音色数据损坏');
      return sample;
    }
  }
  const hit = customSampleMemory.get(id);
  return hit ? cloneStoredSample(hit) : null;
}

export function loadCustomMidiSample(id: string): Promise<StoredCustomMidiSample | null> {
  if (!CUSTOM_SAMPLE_ID_RE.test(id)) return Promise.resolve(null);
  return serialize([customPendingKey(id)], () => readSample(id));
}

/** Reserve the ID through track commit. Never overwrite an existing local sample. */
export async function importCustomMidiSample(sample: StoredCustomMidiSample, reserved: ReadonlySet<string>) {
  let id = sample.id;
  if (!CUSTOM_SAMPLE_ID_RE.test(id)) throw new Error('自定义音色样本 ID 非法');
  for (;;) {
    const release = retainCustomSample(id);
    try {
      const result = await serialize([customPendingKey(id)], async () => {
        const existing = await readSample(id);
        if (!existing) {
          await storeSample({ ...sample, id, bytes: sample.bytes.slice() }, true);
          return { id, created: true, release };
        }
        if (existing.bytes.length === sample.bytes.length && existing.bytes.every((b, i) => b === sample.bytes[i])) {
          return { id, created: false, release };
        }
        return null;
      });
      if (result) return result;
    } catch (error) {
      release();
      throw error;
    }
    release();
    do { id = createCustomSampleId(); } while (reserved.has(id));
  }
}

async function removeSample(id: string) {
  if (hasIndexedDb()) await writeStore(store => store.delete(id), CUSTOM_SAMPLE_STORE_NAME);
  customSampleMemory.delete(id);
}

export function deleteCustomMidiSample(id: string): Promise<void> {
  if (!CUSTOM_SAMPLE_ID_RE.test(id)) return Promise.resolve();
  return serialize([customPendingKey(id)], () => removeSample(id));
}

async function listCustomMidiSampleIds(): Promise<string[]> {
  const ids = new Set<string>(customSampleMemory.keys());
  if (hasIndexedDb()) {
    const db = await openMidiDb();
    try {
      if (!db.objectStoreNames?.contains?.(CUSTOM_SAMPLE_STORE_NAME)) {
        return [...ids];
      }
      const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const tx = db.transaction(CUSTOM_SAMPLE_STORE_NAME, 'readonly');
        const req = tx.objectStore(CUSTOM_SAMPLE_STORE_NAME).getAllKeys();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('读取自定义音色列表失败'));
        tx.onabort = () => reject(tx.error ?? new Error('读取自定义音色列表中止'));
      });
      for (const k of keys) {
        if (typeof k === 'string' && CUSTOM_SAMPLE_ID_RE.test(k)) ids.add(k);
      }
    } finally {
      db.close();
    }
  }
  return [...ids];
}

/** Delete any custom MIDI sample blobs no longer referenced by any stored track (or extraKeepIds). */
export async function pruneUnreferencedCustomMidiSamples(
  extraKeepIds?: ReadonlySet<string>,
  onlyIds?: ReadonlySet<string>,
): Promise<number> {
  const revision = referenceRevision;
  const referenced = new Set<string>(extraKeepIds);
  let sampleIds: string[];
  try {
    sampleIds = (await listCustomMidiSampleIds()).filter(id => !onlyIds || onlyIds.has(id));
    if (!sampleIds.length) return 0;
    // Playback may tolerate a stale fallback. Deletion needs the persisted AND dirty references.
    for (const key of await listMidiTrackKeys()) {
      if (hasIndexedDb()) {
        const raw = await readStore(store => store.get(key));
        if (raw != null) for (const id of collectReferencedCustomSampleIds(parseMidiTrack(raw))) referenced.add(id);
      }
      const track = memoryFallback.get(key);
      if (track) for (const id of collectReferencedCustomSampleIds(track)) referenced.add(id);
    }
  } catch { return 0; }

  let removed = 0;
  for (const id of sampleIds) {
    if (referenced.has(id)) continue;
    await serialize([customPendingKey(id)], async () => {
      if (retained.has(id) || revision !== referenceRevision) return;
      await removeSample(id);
      removed++;
    }).catch(() => {});
  }
  return removed;
}

function transferTrack(from: string, to: string, move: boolean): Promise<boolean> {
  return serialize([from, to], async () => {
    const track = await readTrackStrict(from);
    if (!track) return false;
    if (from !== to) {
      await writeTrack(to, track);
      if (move) await removeTrack(from);
    }
    return true;
  });
}

export function migrateMidiTrackKey(from: string, to: string): Promise<boolean> {
  return transferTrack(from, to, true);
}

export function copyMidiTrack(from: string, to: string): Promise<boolean> {
  return transferTrack(from, to, false);
}

export async function restoreProjectMidiSnapshot(
  projectId: string,
  midiTracks: Record<string, MidiTrack>,
  midiSamples: readonly StoredCustomMidiSample[],
  commit: (remapped: { midiTracks: Record<string, MidiTrack>; midiSamples: StoredCustomMidiSample[] }) => Promise<void>,
): Promise<void> {
  const reserved = new Set(midiSamples.map(sample => sample.id));
  const claims = new Map<string, Awaited<ReturnType<typeof importCustomMidiSample>>>();
  const created = new Set<string>();
  const remappedSamples: StoredCustomMidiSample[] = [];
  const seenSamples = new Set<string>();
  let committed = false;
  const prefix = projectId + ':';
  try {
    for (const sample of midiSamples) {
      const bytes = sample.bytes.slice();
      const claim = await importCustomMidiSample({ ...sample, bytes }, reserved);
      claims.set(sample.id, claim);
      reserved.add(claim.id);
      if (claim.created) created.add(claim.id);
      if (!seenSamples.has(claim.id)) {
        seenSamples.add(claim.id);
        remappedSamples.push({ ...sample, id: claim.id, bytes: bytes.slice() });
      }
    }
    const nextTracks = new Map<string, MidiTrack>();
    const remappedTracks: Record<string, MidiTrack> = {};
    for (const [diffId, track] of Object.entries(midiTracks)) {
      const copy = parseMidiTrack(track);
      for (const ch of copy.channels ?? []) {
        if (ch.customSample) {
          ch.customSample.id = claims.get(ch.customSample.id)?.id ?? ch.customSample.id;
        }
      }
      const key = midiTrackKey(projectId, diffId);
      if (!key) continue;
      nextTracks.set(key, copy);
      remappedTracks[diffId] = structuredClone(copy);
    }
    const existingKeys = (await listMidiTrackKeys()).filter(key => key.startsWith(prefix));
    const allKeys = [...new Set([...existingKeys, ...nextTracks.keys()])];
    await serialize(allKeys, async () => {
      const previousTracks = new Map<string, MidiTrack>();
      for (const key of existingKeys) {
        const prev = await readTrackStrict(key);
        if (prev) previousTracks.set(key, prev);
      }
      const writtenKeys: string[] = [];
      try {
        for (const [key, track] of nextTracks) {
          writtenKeys.push(key);
          await writeTrack(key, track);
        }
        for (const key of existingKeys) {
          if (!nextTracks.has(key)) await removeTrack(key);
        }
        await commit({ midiTracks: remappedTracks, midiSamples: remappedSamples });
        committed = true;
      } catch (error) {
        for (const [key, prev] of previousTracks) {
          await writeTrack(key, prev).catch(() => {});
        }
        for (const key of writtenKeys) {
          if (!previousTracks.has(key)) await removeTrack(key).catch(() => {});
        }
        throw error;
      }
    });
  } finally {
    for (const claim of claims.values()) claim.release();
    if (!committed && created.size) await pruneUnreferencedCustomMidiSamples(undefined, created);
  }
}

export async function snapshotProjectMidi(projectId: string): Promise<{ midiTracks: Record<string, MidiTrack>; midiSamples: StoredCustomMidiSample[] }> {
  const keys = await listMidiTrackKeys();
  const prefix = projectId + ':';
  const midiTracks: Record<string, MidiTrack> = {};
  const sampleIds = new Set<string>();
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const diffId = key.slice(prefix.length);
    const track = await loadMidiTrackForBackup(key);
    if (!track) throw new Error('本机 MIDI 轨道读取失败');
    const copy = structuredClone(track);
    midiTracks[diffId] = copy;
    for (const sampleId of collectReferencedCustomSampleIds(copy)) sampleIds.add(sampleId);
  }
  const midiSamples: StoredCustomMidiSample[] = [];
  for (const sampleId of sampleIds) {
    const sample = await loadCustomMidiSample(sampleId);
    if (sample) midiSamples.push({ ...sample, bytes: sample.bytes.slice() });
  }
  return { midiTracks, midiSamples };
}
