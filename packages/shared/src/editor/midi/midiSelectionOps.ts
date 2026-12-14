import {
  MAX_MIDI_NOTES,
  MAX_MIDI_PITCH,
  MIN_MIDI_PITCH,
  clampMidiLength,
  clampMidiPitch,
  createMidiNoteId,
  setVelocity,
  sortMidiNotes,
  updateActiveChannelTrack,
  type MidiNote,
  type MidiTrack,
} from './midiTrack';

export interface MidiNoteSnapshot {
  id: string;
  time: number;
  length: number;
  pitch: number;
  velocity: number;
}

export type MidiNoteOperation =
  | {
      kind: 'move';
      snapshots: readonly MidiNoteSnapshot[];
      deltaTimeMs: number;
      deltaPitch: number;
    }
  | {
      kind: 'resize';
      snapshots: readonly MidiNoteSnapshot[];
      deltaLengthMs: number;
      minLengthMs: number;
    }
  | {
      kind: 'delete';
    }
  | {
      kind: 'setVelocity';
      velocity: number;
    };

/** Remove any selected IDs that no longer exist in the track. */
export function pruneSelection(
  selectedIds: ReadonlySet<string>,
  notes: readonly MidiNote[],
): Set<string> {
  if (selectedIds.size === 0 || notes.length === 0) return new Set();
  const valid = new Set(notes.map((n) => n.id));
  const next = new Set<string>();
  for (const id of selectedIds) {
    if (valid.has(id)) next.add(id);
  }
  return next;
}

/**
 * Resolve the unified operation target IDs for an anchor note:
 * if `anchorId` is already selected, operate on the whole selection; otherwise operate on `[anchorId]`.
 */
export function resolveOperationTargets(
  selectedIds: ReadonlySet<string>,
  anchorId: string,
  notes: readonly MidiNote[],
): string[] {
  const noteSet = new Set(notes.map((n) => n.id));
  if (!noteSet.has(anchorId)) return [];
  if (selectedIds.has(anchorId)) {
    return notes.filter((n) => selectedIds.has(n.id)).map((n) => n.id);
  }
  return [anchorId];
}

/** Update selection on note pointerdown (`additive` toggles membership; normal preserves group or selects single). */
export function applyNoteClickSelection(
  selectedIds: ReadonlySet<string>,
  noteId: string,
  additive: boolean,
): Set<string> {
  if (additive) {
    const next = new Set(selectedIds);
    if (next.has(noteId)) {
      next.delete(noteId);
    } else {
      next.add(noteId);
    }
    return next;
  }
  if (selectedIds.has(noteId)) {
    return new Set(selectedIds);
  }
  return new Set([noteId]);
}

/** Apply marquee box hit IDs over `baseSelection` in replace or Shift-toggle mode. */
export function applyMarqueeSelection(
  baseSelection: ReadonlySet<string>,
  hitIds: readonly string[],
  mode: 'replace' | 'toggle',
): Set<string> {
  if (mode === 'replace') {
    return new Set(hitIds);
  }
  const next = new Set(baseSelection);
  for (const id of hitIds) {
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
  }
  return next;
}

/** Capture immutable note snapshots for all target IDs prior to a relative drag gesture. */
export function captureNoteSnapshots(
  notes: readonly MidiNote[],
  targetIds: readonly string[],
): MidiNoteSnapshot[] {
  if (targetIds.length === 0) return [];
  const targetSet = new Set(targetIds);
  const snapshots: MidiNoteSnapshot[] = [];
  for (const n of notes) {
    if (!targetSet.has(n.id)) continue;
    snapshots.push({
      id: n.id,
      time: n.time,
      length: n.length,
      pitch: n.pitch,
      velocity: n.velocity,
    });
  }
  return snapshots;
}

function clampGroupDelta(
  snapshots: readonly { time: number; pitch: number }[],
  deltaTimeMs: number,
  deltaPitch: number,
): { effDt: number; effDp: number } {
  if (snapshots.length === 0) return { effDt: 0, effDp: 0 };
  let minTime = Infinity;
  let minPitch = Infinity;
  let maxPitch = -Infinity;
  for (const s of snapshots) {
    if (s.time < minTime) minTime = s.time;
    if (s.pitch < minPitch) minPitch = s.pitch;
    if (s.pitch > maxPitch) maxPitch = s.pitch;
  }
  const safeDt = Number.isFinite(deltaTimeMs) ? deltaTimeMs : 0;
  const safeDp = Number.isFinite(deltaPitch) ? Math.round(deltaPitch) : 0;
  const effDt = Math.max(-minTime, safeDt);
  const effDp = Math.max(MIN_MIDI_PITCH - minPitch, Math.min(MAX_MIDI_PITCH - maxPitch, safeDp));
  return { effDt, effDp };
}

/** Duplicate 1 or N target notes in a single unified path, clamping optional offsets as a group. */
export function duplicateNotes(
  track: MidiTrack,
  targetIds: readonly string[],
  offset?: { deltaTimeMs?: number; deltaPitch?: number },
): { track: MidiTrack; createdNotes: MidiNote[]; idMap: Map<string, string> } {
  const idMap = new Map<string, string>();
  const createdNotes: MidiNote[] = [];

  const nextTrack = updateActiveChannelTrack(track, (view) => {
    if (targetIds.length === 0 || view.notes.length >= MAX_MIDI_NOTES) {
      return view;
    }

    const targetSet = new Set(targetIds);
    const existingIds = new Set(view.notes.map((n) => n.id));
    const sources = view.notes.filter((n) => targetSet.has(n.id));
    if (sources.length === 0) {
      return view;
    }

    const { effDt, effDp } = clampGroupDelta(
      sources,
      offset?.deltaTimeMs ?? 0,
      offset?.deltaPitch ?? 0,
    );
    const room = Math.max(0, MAX_MIDI_NOTES - view.notes.length);

    for (const src of sources) {
      if (createdNotes.length >= room) break;
      let newId = createMidiNoteId();
      while (existingIds.has(newId)) {
        newId = createMidiNoteId();
      }
      existingIds.add(newId);
      const clone: MidiNote = {
        id: newId,
        time: Math.max(0, src.time + effDt),
        length: clampMidiLength(src.length),
        pitch: clampMidiPitch(src.pitch + effDp),
        velocity: src.velocity,
      };
      createdNotes.push(clone);
      idMap.set(src.id, newId);
    }

    if (createdNotes.length === 0) {
      return view;
    }

    return {
      ...view,
      notes: sortMidiNotes([...view.notes, ...createdNotes]),
    };
  });

  return {
    track: nextTrack,
    createdNotes,
    idMap,
  };
}

/**
 * Execute any note mutation (`move`, `resize`, `delete`, `setVelocity`) uniformly over `targetIds`
 * (where a single-note action is strictly `targetIds = [id]`).
 */
export function applyNoteOperation(
  track: MidiTrack,
  targetIds: readonly string[],
  op: MidiNoteOperation,
): MidiTrack {
  if (targetIds.length === 0) return track;

  switch (op.kind) {
    case 'delete': {
      return updateActiveChannelTrack(track, (view) => {
        const idSet = new Set(targetIds);
        const next = view.notes.filter((n) => !idSet.has(n.id));
        return next.length === view.notes.length ? view : { ...view, notes: next };
      });
    }

    case 'setVelocity': {
      return setVelocity(track, targetIds, op.velocity);
    }

    case 'move': {
      return updateActiveChannelTrack(track, (view) => {
        if (op.snapshots.length === 0) return view;
        const targetSet = new Set(targetIds);
        const activeSnaps = op.snapshots.filter((s) => targetSet.has(s.id));
        if (activeSnaps.length === 0) return view;

        const { effDt, effDp } = clampGroupDelta(activeSnaps, op.deltaTimeMs, op.deltaPitch);
        const snapById = new Map(activeSnaps.map((s) => [s.id, s]));
        let changed = false;

        const next = view.notes.map((n) => {
          const snap = snapById.get(n.id);
          if (!snap) return n;
          const nextTime = Math.max(0, snap.time + effDt);
          const nextPitch = clampMidiPitch(snap.pitch + effDp);
          if (n.time === nextTime && n.pitch === nextPitch) return n;
          changed = true;
          return { ...n, time: nextTime, pitch: nextPitch };
        });
        return changed ? { ...view, notes: sortMidiNotes(next) } : view;
      });
    }

    case 'resize': {
      return updateActiveChannelTrack(track, (view) => {
        if (op.snapshots.length === 0 || !Number.isFinite(op.deltaLengthMs)) return view;
        const targetSet = new Set(targetIds);
        const snapById = new Map(
          op.snapshots.filter((s) => targetSet.has(s.id)).map((s) => [s.id, s]),
        );
        if (snapById.size === 0) return view;
        const minLen = Math.max(1, Number.isFinite(op.minLengthMs) ? op.minLengthMs : 1);
        let changed = false;

        const next = view.notes.map((n) => {
          const snap = snapById.get(n.id);
          if (!snap) return n;
          const nextLen = clampMidiLength(Math.max(minLen, snap.length + op.deltaLengthMs));
          if (n.length === nextLen) return n;
          changed = true;
          return { ...n, length: nextLen };
        });
        return changed ? { ...view, notes: next } : view;
      });
    }
  }
}
