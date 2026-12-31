import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { loadMidiTrack, retainCustomSample, saveMidiTrack } from './midiStore';
import { cloneDefaultMidiTrack, collectReferencedCustomSampleIds, parseMidiTrack, type MidiTrack } from './midiTrack';

const SAVE_DEBOUNCE_MS = 400;

export type MidiTrackUpdater = MidiTrack | ((prev: MidiTrack) => MidiTrack);

interface TrackMeta { dirty: boolean; loading: boolean; saveError: string | null }

function sessionFor(key: string | null) {
  return {
    key, track: cloneDefaultMidiTrack(), dirty: false, loading: !!key, saveError: null as string | null,
    releases: [] as (() => void)[],
    sequence: 0, pendingEdits: [] as MidiTrackUpdater[], ready: Promise.resolve(),
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  };
}

type Session = ReturnType<typeof sessionFor>;

function applyEdit(track: MidiTrack, edit: MidiTrackUpdater) {
  return parseMidiTrack(typeof edit === 'function' ? edit(track) : edit);
}

export function useMidiTrack(key: string | null):
    readonly [MidiTrack, (edit: MidiTrackUpdater) => void, () => Promise<boolean>, TrackMeta, () => (commit: boolean) => void] {
  const current = useRef<Session | null>(null);
  const previousFlush = useRef(Promise.resolve(true));
  const failedKeys = useRef(new Map<string, string>());
  const [track, setTrack] = useState(cloneDefaultMidiTrack);
  const [meta, setMeta] = useState<TrackMeta>({ dirty: false, loading: !!key, saveError: null });
  const publish = useCallback((s: Session) => {
    if (current.current !== s) return;
    s.releases.forEach(release => release());
    s.releases = collectReferencedCustomSampleIds(s.track).map(retainCustomSample);
    setTrack(s.track);
    setMeta({ dirty: s.dirty, loading: s.loading, saveError: s.saveError });
  }, []);

  const persist = useCallback(async (s: Session) => {
    clearTimeout(s.timer);
    await s.ready;
    if (!s.key || !s.dirty) return true;
    const sequence = s.sequence;
    try {
      await saveMidiTrack(s.key, s.track);
      if (sequence === s.sequence) {
        s.dirty = false;
        s.saveError = null;
        failedKeys.current.delete(s.key);
      }
      return true;
    } catch (err) {
      s.saveError = err instanceof Error ? err.message : String(err);
      failedKeys.current.set(s.key, s.saveError);
      return false;
    } finally { publish(s); }
  }, [publish]);

  useLayoutEffect(() => {
    const s = sessionFor(key);
    current.current = s;
    publish(s);
    s.ready = previousFlush.current.then(async () => {
      if (!key) return;
      const loaded = await loadMidiTrack(key);
      s.track = s.pendingEdits.reduce(applyEdit, loaded ?? cloneDefaultMidiTrack());
      s.pendingEdits.length = 0;
      s.loading = false;
      s.saveError = failedKeys.current.get(key) ?? null;
      s.dirty ||= s.saveError !== null;
      publish(s);
    });
    return () => {
      current.current = null;
      previousFlush.current = persist(s).finally(() => s.releases.forEach(release => release()));
    };
  }, [key, persist, publish]);

  const update = useCallback((edit: MidiTrackUpdater) => {
    const s = current.current;
    if (!s) return;
    if (s.loading) s.pendingEdits.push(edit);
    s.track = applyEdit(s.track, edit);
    if (s.key) {
      s.dirty = true;
      s.sequence++;
      clearTimeout(s.timer);
      s.timer = setTimeout(() => { void persist(s); }, SAVE_DEBOUNCE_MS);
    }
    publish(s);
  }, [persist, publish]);

  const suspend = useCallback(() => {
    const s = current.current;
    if (s) clearTimeout(s.timer);
    return (commit: boolean) => {
      if (!s) return;
      if (commit) {
        clearTimeout(s.timer);
        s.dirty = false;
        s.pendingEdits.length = 0;
        s.saveError = null;
        s.sequence++;
        if (s.key) failedKeys.current.delete(s.key);
        publish(s);
        return;
      }
      if (s.dirty && s.key) {
        clearTimeout(s.timer);
        s.timer = setTimeout(() => { void persist(s); }, SAVE_DEBOUNCE_MS);
      }
    };
  }, [persist, publish]);

  const flush = useCallback(() => current.current ? persist(current.current) : previousFlush.current, [persist]);
  return [track, update, flush, meta, suspend];
}
