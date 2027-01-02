import {
  DEFAULT_NEW_SYNTH_MIX,
  RAW_MIDI_MIX,
  cloneMidiMix,
  sanitizeMidiMix,
  type MidiSynthMix,
} from './midiMixer';

export type BuiltinMidiTimbreId = 'piano' | 'acoustic-guitar' | 'electric-guitar' | 'violin';
export type MidiTimbreId = BuiltinMidiTimbreId | 'custom';
export type MidiCustomSampleSource = 'library' | 'local';
export type MidiExportMode = 'mount' | 'free-slot';
export type MidiMountBank = 'auto' | 'normal' | 'soft' | 'drum';
export type MidiMountName = 'hitnormal' | 'hitwhistle' | 'hitfinish' | 'hitclap';

export interface MidiCustomSample {
  id: string;
  name: string;
  source: MidiCustomSampleSource;
  entryKey?: string;
  rootNote: number;
  detectedPitch?: number | null;
  mime?: string;
}

export function isBuiltinMidiTimbre(timbre: unknown): timbre is BuiltinMidiTimbreId {
  return (
    timbre === 'piano' ||
    timbre === 'acoustic-guitar' ||
    timbre === 'electric-guitar' ||
    timbre === 'violin'
  );
}

export const MIN_MIDI_PITCH = 21;
export const MAX_MIDI_PITCH = 108;
export const MIN_MIDI_LENGTH_MS = 1;
export const MAX_MIDI_LENGTH_MS = 60000;
export const MIN_MIDI_VELOCITY = 0.05;
export const MAX_MIDI_VELOCITY = 1;
export const MIN_LANE_HEIGHT = 48;
export const MAX_LANE_HEIGHT = 480;
export const MAX_MIDI_NOTES = 5000;
export const MAX_SYNTH_CHANNELS = 16;
export const MAX_SYNTH_NAME_LEN = 24;
export const MAX_CUSTOM_SAMPLE_NAME_LEN = 64;
export const CUSTOM_SAMPLE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export interface MidiNote {
  id: string;
  time: number;
  length: number;
  pitch: number;
  velocity: number;
}

export interface MidiSynthChannel {
  id: string;
  name: string;
  timbre: MidiTimbreId;
  customSample?: MidiCustomSample;
  enabled: boolean;
  notes: MidiNote[];
  mix?: MidiSynthMix;
}

export interface ScheduledMidiNote extends MidiNote {
  timbre: MidiTimbreId;
  customSample?: MidiCustomSample;
  channelId: string;
  mix?: MidiSynthMix;
}

export interface MidiTrack {
  version: 1;
  timbre: MidiTimbreId;
  notes: MidiNote[];
  channels?: MidiSynthChannel[];
  activeChannelId?: string | null;
  exportMode: MidiExportMode;
  mountBank: MidiMountBank;
  mountName: MidiMountName;
  laneVisible: boolean;
  laneHeight: number;
  muted: boolean;
}

export const DEFAULT_MIDI_TRACK: MidiTrack = {
  version: 1,
  timbre: 'piano',
  notes: [],
  exportMode: 'mount',
  mountBank: 'auto',
  mountName: 'hitnormal',
  laneVisible: true,
  laneHeight: 96,
  muted: false,
};

let noteCounter = 0;
let channelCounter = 0;
let customSampleCounter = 0;

/** Generate a monotonic unique MIDI note ID. */
export function createMidiNoteId(): string {
  noteCounter += 1;
  return `m_${Date.now().toString(36)}_${noteCounter}`;
}

/** Generate a monotonic unique synth channel ID. */
export function createMidiChannelId(): string {
  channelCounter += 1;
  return `synth_${Date.now().toString(36)}_${channelCounter}`;
}

/** Generate a monotonic unique custom sample ID matching CUSTOM_SAMPLE_ID_RE. */
export function createCustomSampleId(): string {
  customSampleCounter += 1;
  const rand = Math.random().toString(36).slice(2, 6);
  return `cs_${Date.now().toString(36)}_${customSampleCounter}_${rand}`;
}

function stripControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += text[i];
    }
  }
  return out;
}

/** Validate and normalize a custom sample descriptor; returns null if unsafe or incomplete. */
export function sanitizeCustomSample(raw: unknown): MidiCustomSample | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !CUSTOM_SAMPLE_ID_RE.test(obj.id)) return null;
  if (obj.source !== 'library' && obj.source !== 'local') return null;

  const rawName = typeof obj.name === 'string' ? stripControlChars(obj.name).trim() : '';
  const name = rawName.slice(0, MAX_CUSTOM_SAMPLE_NAME_LEN);
  if (!name) return null;

  let entryKey: string | undefined;
  if (obj.source === 'library') {
    if (typeof obj.entryKey !== 'string') return null;
    const cleanKey = stripControlChars(obj.entryKey).trim();
    if (!cleanKey || cleanKey.length > 512) return null;
    entryKey = cleanKey;
  }

  const rootNote =
    typeof obj.rootNote === 'number' && Number.isFinite(obj.rootNote)
      ? clampMidiPitch(obj.rootNote)
      : 60;

  let detectedPitch: number | null | undefined;
  if (typeof obj.detectedPitch === 'number' && Number.isFinite(obj.detectedPitch)) {
    detectedPitch = clampMidiPitch(obj.detectedPitch);
  } else if (obj.detectedPitch === null) {
    detectedPitch = null;
  }

  const rawMime = typeof obj.mime === 'string' ? stripControlChars(obj.mime).trim().slice(0, 128) : '';

  const out: MidiCustomSample = {
    id: obj.id,
    name,
    source: obj.source,
    rootNote,
  };
  if (entryKey !== undefined) out.entryKey = entryKey;
  if (detectedPitch !== undefined) out.detectedPitch = detectedPitch;
  if (rawMime) out.mime = rawMime;
  return out;
}

const DEFAULT_SYNTH_LABELS: Record<MidiTimbreId, string> = {
  piano: '基础钢琴',
  'acoustic-guitar': '木吉他',
  'electric-guitar': '电吉他',
  violin: '小提琴',
  custom: '自定义音色',
};

const ALL_DEFAULT_SYNTH_BASE_NAMES = new Set<string>(Object.values(DEFAULT_SYNTH_LABELS));

/** Generate a clean human-readable default synth name for the selected timbre. */
export function defaultSynthName(timbre: MidiTimbreId, ordinal = 1): string {
  const base = DEFAULT_SYNTH_LABELS[timbre] ?? '合成器';
  return ordinal > 1 ? `${base} ${ordinal}` : base;
}

/** Resolve all synth channels, treating undefined `channels` as a legacy single-channel track and `[]` as 0 synths. */
export function resolveMidiChannels(track: MidiTrack): MidiSynthChannel[] {
  if (Array.isArray(track.channels)) {
    return track.channels;
  }
  const legacyTimbre: BuiltinMidiTimbreId = isBuiltinMidiTimbre(track.timbre) ? track.timbre : 'piano';
  return [
    {
      id: track.activeChannelId || 'synth_default',
      name: defaultSynthName(legacyTimbre),
      timbre: legacyTimbre,
      enabled: true,
      notes: track.notes,
      mix: cloneMidiMix(RAW_MIDI_MIX),
    },
  ];
}

/** Return the currently selected synth channel, or null when 0 synths remain. */
export function getActiveMidiChannel(track: MidiTrack): MidiSynthChannel | null {
  const channels = resolveMidiChannels(track);
  if (channels.length === 0) return null;
  if (track.activeChannelId) {
    const match = channels.find((ch) => ch.id === track.activeChannelId);
    if (match) return match;
  }
  return channels[0];
}

/** Sync top-level `timbre`, `notes`, `channels`, and `activeChannelId` consistently. */
export function withSyncedActiveChannel(
  track: MidiTrack,
  channels: MidiSynthChannel[],
  activeChannelId: string | null,
): MidiTrack {
  const trimmed = channels.slice(0, MAX_SYNTH_CHANNELS);
  const resolvedActive =
    trimmed.length === 0
      ? null
      : (activeChannelId ? trimmed.find((ch) => ch.id === activeChannelId) : undefined) ?? trimmed[0];
  const fallbackTimbre: BuiltinMidiTimbreId = isBuiltinMidiTimbre(track.timbre) ? track.timbre : 'piano';
  return {
    ...track,
    channels: trimmed,
    activeChannelId: resolvedActive?.id ?? null,
    timbre: resolvedActive?.timbre ?? fallbackTimbre,
    notes: resolvedActive?.notes ?? [],
  };
}

function nextAvailableSynthName(channels: readonly MidiSynthChannel[], timbre: MidiTimbreId): string {
  const used = new Set(channels.map((ch) => ch.name));
  let idx = 1;
  while (used.has(defaultSynthName(timbre, idx))) {
    idx += 1;
  }
  return defaultSynthName(timbre, idx);
}

function nextAvailableBaseName(channels: readonly MidiSynthChannel[], rawBase: string): string {
  const used = new Set(channels.map((ch) => ch.name));
  const cleanBase = stripControlChars(rawBase).trim() || '自定义音色';
  const base = cleanBase.slice(0, MAX_SYNTH_NAME_LEN);
  if (!used.has(base)) return base;
  let idx = 2;
  while (true) {
    const suffix = ` ${idx}`;
    const candidate = `${cleanBase.slice(0, Math.max(1, MAX_SYNTH_NAME_LEN - suffix.length))}${suffix}`;
    if (!used.has(candidate)) return candidate;
    idx += 1;
  }
}

/** Append a new enabled synth channel (up to MAX_SYNTH_CHANNELS) and select it. */
export function addSynthChannel(
  track: MidiTrack,
  timbre: BuiltinMidiTimbreId = 'piano',
  name?: string,
): MidiTrack {
  const existing = resolveMidiChannels(track);
  if (existing.length >= MAX_SYNTH_CHANNELS) return track;
  const cleanName = typeof name === 'string' ? stripControlChars(name).trim().slice(0, MAX_SYNTH_NAME_LEN) : '';
  const channel: MidiSynthChannel = {
    id: createMidiChannelId(),
    name: cleanName || nextAvailableSynthName(existing, timbre),
    timbre,
    enabled: true,
    notes: [],
    mix: cloneMidiMix(DEFAULT_NEW_SYNTH_MIX),
  };
  return withSyncedActiveChannel(track, [...existing, channel], channel.id);
}

/** Append a new enabled custom-timbre synth channel and select it. */
export function addCustomSynthChannel(
  track: MidiTrack,
  sample: MidiCustomSample,
  name?: string,
): MidiTrack {
  const cleanSample = sanitizeCustomSample(sample);
  if (!cleanSample) return track;
  const existing = resolveMidiChannels(track);
  if (existing.length >= MAX_SYNTH_CHANNELS) return track;
  const cleanName = typeof name === 'string' ? stripControlChars(name).trim().slice(0, MAX_SYNTH_NAME_LEN) : '';
  const channel: MidiSynthChannel = {
    id: createMidiChannelId(),
    name: cleanName || nextAvailableBaseName(existing, cleanSample.name),
    timbre: 'custom',
    customSample: cleanSample,
    enabled: true,
    notes: [],
    mix: cloneMidiMix(DEFAULT_NEW_SYNTH_MIX),
  };
  return withSyncedActiveChannel(track, [...existing, channel], channel.id);
}

/** Remove a synth channel by ID (explicitly allows deleting down to 0 channels). */
export function deleteSynthChannel(track: MidiTrack, channelId: string): MidiTrack {
  const existing = resolveMidiChannels(track);
  const idx = existing.findIndex((ch) => ch.id === channelId);
  if (idx < 0) return track;
  const next = existing.filter((ch) => ch.id !== channelId);
  const currentActive = getActiveMidiChannel(track);
  let nextActiveId: string | null = currentActive?.id ?? null;
  if (next.length === 0) {
    nextActiveId = null;
  } else if (nextActiveId === channelId || !next.some((ch) => ch.id === nextActiveId)) {
    const fallback = next[Math.min(idx, next.length - 1)];
    nextActiveId = fallback?.id ?? null;
  }
  return withSyncedActiveChannel(track, next, nextActiveId);
}

/** Rename a synth channel cleanly (clamped to MAX_SYNTH_NAME_LEN; empty strings ignored). */
export function renameSynthChannel(track: MidiTrack, channelId: string, name: string): MidiTrack {
  const trimmed = name.trim().slice(0, MAX_SYNTH_NAME_LEN);
  if (!trimmed) return track;
  const existing = resolveMidiChannels(track);
  let changed = false;
  const next = existing.map((ch) => {
    if (ch.id !== channelId || ch.name === trimmed) return ch;
    changed = true;
    return { ...ch, name: trimmed };
  });
  if (!changed) return track;
  const active = getActiveMidiChannel(track);
  return withSyncedActiveChannel(track, next, active?.id ?? null);
}

/** Toggle a synth channel's enabled state (controls both playback & export participation). */
export function toggleSynthChannelEnabled(track: MidiTrack, channelId: string): MidiTrack {
  const existing = resolveMidiChannels(track);
  let changed = false;
  const next = existing.map((ch) => {
    if (ch.id !== channelId) return ch;
    changed = true;
    return { ...ch, enabled: !ch.enabled };
  });
  if (!changed) return track;
  const active = getActiveMidiChannel(track);
  return withSyncedActiveChannel(track, next, active?.id ?? null);
}

function isDefaultAutoSynthName(name: string): boolean {
  for (const base of ALL_DEFAULT_SYNTH_BASE_NAMES) {
    if (name === base || (name.startsWith(`${base} `) && /^\d+$/.test(name.slice(base.length + 1)))) {
      return true;
    }
  }
  return false;
}

function isDerivedSampleName(name: string, sampleName?: string): boolean {
  if (!sampleName) return false;
  const cleanBase = stripControlChars(sampleName).trim().slice(0, MAX_SYNTH_NAME_LEN);
  if (!cleanBase) return false;
  if (name === cleanBase) return true;
  const match = /^(.*?) (\d+)$/.exec(name);
  if (!match) return false;
  const expectedPrefix = stripControlChars(sampleName).trim().slice(0, Math.max(1, MAX_SYNTH_NAME_LEN - ` ${match[2]}`.length));
  return match[1] === expectedPrefix;
}

/** Switch a synth channel to a built-in timbre (clearing any custom sample and updating auto names). */
export function setSynthChannelTimbre(
  track: MidiTrack,
  channelId: string,
  timbre: BuiltinMidiTimbreId,
): MidiTrack {
  const existing = resolveMidiChannels(track);
  let changed = false;
  const next = existing.map((ch) => {
    if (ch.id !== channelId || (ch.timbre === timbre && !ch.customSample)) return ch;
    changed = true;
    const shouldRename = isDefaultAutoSynthName(ch.name) || isDerivedSampleName(ch.name, ch.customSample?.name);
    const others = existing.filter((o) => o.id !== ch.id);
    const { customSample: _dropped, ...rest } = ch;
    void _dropped;
    return {
      ...rest,
      timbre,
      name: shouldRename ? nextAvailableSynthName(others, timbre) : ch.name,
    };
  });
  if (!changed) return track;
  const active = getActiveMidiChannel(track);
  return withSyncedActiveChannel(track, next, active?.id ?? null);
}

/** Assign or replace a synth channel's custom sample (switching timbre to 'custom'). */
export function setSynthChannelCustomSample(
  track: MidiTrack,
  channelId: string,
  sample: MidiCustomSample,
): MidiTrack {
  const cleanSample = sanitizeCustomSample(sample);
  if (!cleanSample) return track;
  const existing = resolveMidiChannels(track);
  let changed = false;
  const next = existing.map((ch) => {
    if (ch.id !== channelId) return ch;
    changed = true;
    const shouldRename = isDefaultAutoSynthName(ch.name) || isDerivedSampleName(ch.name, ch.customSample?.name);
    const others = existing.filter((o) => o.id !== ch.id);
    return {
      ...ch,
      timbre: 'custom' as const,
      customSample: cleanSample,
      name: shouldRename ? nextAvailableBaseName(others, cleanSample.name) : ch.name,
    };
  });
  if (!changed) return track;
  const active = getActiveMidiChannel(track);
  return withSyncedActiveChannel(track, next, active?.id ?? null);
}

/** Update the root note (21..108) on a custom-timbre synth channel. */
export function setSynthChannelCustomRootNote(
  track: MidiTrack,
  channelId: string,
  rootNote: number,
): MidiTrack {
  if (!Number.isFinite(rootNote)) return track;
  const clamped = clampMidiPitch(rootNote);
  const existing = resolveMidiChannels(track);
  let changed = false;
  const next = existing.map((ch) => {
    if (ch.id !== channelId || ch.timbre !== 'custom' || !ch.customSample) return ch;
    if (ch.customSample.rootNote === clamped) return ch;
    changed = true;
    return {
      ...ch,
      customSample: {
        ...ch.customSample,
        rootNote: clamped,
      },
    };
  });
  if (!changed) return track;
  const active = getActiveMidiChannel(track);
  return withSyncedActiveChannel(track, next, active?.id ?? null);
}

/** Collect all deduplicated custom sample IDs referenced by any synth channel in the track. */
export function collectReferencedCustomSampleIds(track: MidiTrack): string[] {
  const ids = new Set<string>();
  for (const ch of resolveMidiChannels(track)) {
    if (ch.timbre === 'custom' && ch.customSample && CUSTOM_SAMPLE_ID_RE.test(ch.customSample.id)) {
      ids.add(ch.customSample.id);
    }
  }
  return [...ids];
}

/** Switch the active synth channel shown on the editable roll. */
export function selectSynthChannel(track: MidiTrack, channelId: string): MidiTrack {
  const existing = resolveMidiChannels(track);
  if (!existing.some((ch) => ch.id === channelId)) return track;
  return withSyncedActiveChannel(track, existing, channelId);
}

/** Update a synth channel's per-channel mixer settings cleanly. */
export function setSynthChannelMix(
  track: MidiTrack,
  channelId: string,
  updater: MidiSynthMix | ((prev: MidiSynthMix) => MidiSynthMix),
): MidiTrack {
  const existing = resolveMidiChannels(track);
  let changed = false;
  const next = existing.map((ch) => {
    if (ch.id !== channelId) return ch;
    const prevMix = ch.mix ?? RAW_MIDI_MIX;
    const rawNext = typeof updater === 'function' ? updater(prevMix) : updater;
    const nextMix = sanitizeMidiMix(rawNext, prevMix);
    changed = true;
    return { ...ch, mix: nextMix };
  });
  if (!changed) return track;
  const active = getActiveMidiChannel(track);
  return withSyncedActiveChannel(track, next, active?.id ?? null);
}

/** Run any note-level track updater against the currently active synth channel and mirror top-level fields. */
export function updateActiveChannelTrack(
  track: MidiTrack,
  updater: (activeView: MidiTrack) => MidiTrack,
): MidiTrack {
  if (!Array.isArray(track.channels)) {
    return updater(track);
  }
  const active = getActiveMidiChannel(track);
  if (!active) return track;
  const activeView: MidiTrack = {
    ...track,
    timbre: active.timbre,
    notes: active.notes,
    channels: undefined,
    activeChannelId: undefined,
  };
  const nextView = updater(activeView);
  if (nextView.notes === active.notes) return track;
  const nextChannels = track.channels.map((ch) =>
    ch.id === active.id ? { ...ch, notes: nextView.notes } : ch,
  );
  return withSyncedActiveChannel(track, nextChannels, active.id);
}

/** Collect all notes from enabled synth channels sorted for real-time playback and .osz mixdown export. */
export function collectEnabledMidiNotes(track: MidiTrack): ScheduledMidiNote[] {
  return track.muted ? [] : collectExportableMidiNotes(track);
}

/** Preview mute does not affect which enabled channels are baked into the beatmap. */
export function collectExportableMidiNotes(track: MidiTrack): ScheduledMidiNote[] {
  const out: ScheduledMidiNote[] = [];
  for (const ch of resolveMidiChannels(track)) {
    if (!ch.enabled) continue;
    for (const note of ch.notes) {
      out.push({
        ...note,
        timbre: ch.timbre,
        ...(ch.timbre === 'custom' && ch.customSample ? { customSample: { ...ch.customSample } } : {}),
        channelId: ch.id,
        mix: ch.mix,
      });
    }
  }
  return out.sort((a, b) => a.time - b.time || a.pitch - b.pitch || a.id.localeCompare(b.id));
}

/** Collect enabled notes from non-active synth channels to render as translucent background ghost notes. */
export function collectGhostMidiNotes(track: MidiTrack): ScheduledMidiNote[] {
  const active = getActiveMidiChannel(track);
  if (!active) return [];
  const out: ScheduledMidiNote[] = [];
  for (const ch of resolveMidiChannels(track)) {
    if (!ch.enabled || ch.id === active.id) continue;
    for (const note of ch.notes) {
      out.push({
        ...note,
        timbre: ch.timbre,
        ...(ch.timbre === 'custom' && ch.customSample ? { customSample: { ...ch.customSample } } : {}),
        channelId: ch.id,
        mix: ch.mix,
      });
    }
  }
  return out.sort((a, b) => a.time - b.time || a.pitch - b.pitch || a.id.localeCompare(b.id));
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** Format a MIDI note number into a readable pitch label (e.g., 60 -> C4). */
export function midiNoteName(pitch: number): string {
  const n = Math.round(pitch);
  const name = NOTE_NAMES[((n % 12) + 12) % 12];
  const octave = Math.floor(n / 12) - 1;
  return `${name}${octave}`;
}

export function clampMidiPitch(pitch: number): number {
  return Math.max(MIN_MIDI_PITCH, Math.min(MAX_MIDI_PITCH, Math.round(pitch)));
}

export function clampMidiLength(length: number): number {
  return Math.max(MIN_MIDI_LENGTH_MS, Math.min(MAX_MIDI_LENGTH_MS, length));
}

export function clampMidiVelocity(velocity: number): number {
  return Math.max(MIN_MIDI_VELOCITY, Math.min(MAX_MIDI_VELOCITY, velocity));
}

export function clampLaneHeight(height: number): number {
  return Math.max(MIN_LANE_HEIGHT, Math.min(MAX_LANE_HEIGHT, Math.round(height)));
}

/** Sort MIDI notes deterministically by time, then pitch, then ID. */
export interface MidiNotesRangeIndex<T extends MidiNote = MidiNote> {
  readonly notes: readonly T[];
  readonly maxLength: number;
}

const ghostNotesCache = new WeakMap<MidiTrack, MidiNotesRangeIndex<ScheduledMidiNote>>();
const maxLengthCache = new WeakMap<readonly MidiNote[], number>();

export function getMidiNotesMaxLength(notes: readonly MidiNote[]): number {
  const cached = maxLengthCache.get(notes);
  if (cached !== undefined) return cached;
  let maxLength = 0;
  for (const note of notes) maxLength = Math.max(maxLength, note.length);
  maxLengthCache.set(notes, maxLength);
  return maxLength;
}

export function getCachedGhostMidiNotes(track: MidiTrack): MidiNotesRangeIndex<ScheduledMidiNote> {
  const cached = ghostNotesCache.get(track);
  if (cached) return cached;
  const notes = collectGhostMidiNotes(track);
  const index = { notes, maxLength: getMidiNotesMaxLength(notes) };
  ghostNotesCache.set(track, index);
  return index;
}

export function visibleMidiNotesBounds<T extends Pick<MidiNote, 'time' | 'length'>>(
  notes: readonly T[], start: number, end: number, maxLength: number,
): { lo: number; hi: number } {
  const earliest = start - maxLength;
  let lo = 0, hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (notes[mid].time < earliest) lo = mid + 1;
    else hi = mid;
  }
  let right = notes.length;
  while (hi < right) {
    const mid = (hi + right) >>> 1;
    if (notes[mid].time <= end) hi = mid + 1;
    else right = mid;
  }
  return { lo, hi };
}

export function sortMidiNotes(notes: readonly MidiNote[]): MidiNote[] {
  return [...notes].sort((a, b) => a.time - b.time || a.pitch - b.pitch || a.id.localeCompare(b.id));
}

export function cloneDefaultMidiTrack(): MidiTrack {
  return { ...DEFAULT_MIDI_TRACK, notes: [] };
}

function normalizeNote(note: MidiNote): MidiNote | null {
  if (
    typeof note.id !== 'string' ||
    note.id.length === 0 ||
    !Number.isFinite(note.time) ||
    note.time < 0 ||
    !Number.isFinite(note.length) ||
    !Number.isFinite(note.pitch) ||
    !Number.isFinite(note.velocity)
  ) {
    return null;
  }
  return {
    id: note.id,
    time: note.time,
    length: clampMidiLength(note.length),
    pitch: clampMidiPitch(note.pitch),
    velocity: clampMidiVelocity(note.velocity),
  };
}

/** Immutably add a note to the active synth channel while preserving sort order and note cap. */
export function addNote(track: MidiTrack, note: Omit<MidiNote, 'id'> & { id?: string }): MidiTrack {
  return updateActiveChannelTrack(track, (view) => {
    if (view.notes.length >= MAX_MIDI_NOTES) return view;
    const candidate = normalizeNote({
      id: note.id && note.id.length > 0 ? note.id : createMidiNoteId(),
      time: note.time,
      length: note.length,
      pitch: note.pitch,
      velocity: note.velocity,
    });
    if (!candidate) return view;
    if (view.notes.some((existing) => existing.id === candidate.id)) return view;
    return {
      ...view,
      notes: sortMidiNotes([...view.notes, candidate]),
    };
  });
}

/** Immutably move a note in the active synth channel to a new time and pitch. */
export function moveNote(track: MidiTrack, id: string, time: number, pitch: number): MidiTrack {
  return updateActiveChannelTrack(track, (view) => {
    if (!Number.isFinite(time) || !Number.isFinite(pitch)) return view;
    const clampedTime = Math.max(0, time);
    const clampedPitch = clampMidiPitch(pitch);
    let changed = false;
    const next = view.notes.map((n) => {
      if (n.id !== id) return n;
      if (n.time === clampedTime && n.pitch === clampedPitch) return n;
      changed = true;
      return { ...n, time: clampedTime, pitch: clampedPitch };
    });
    if (!changed) return view;
    return { ...view, notes: sortMidiNotes(next) };
  });
}

/** Immutably resize a note's duration in milliseconds. */
export function resizeNote(track: MidiTrack, id: string, length: number): MidiTrack {
  return updateActiveChannelTrack(track, (view) => {
    if (!Number.isFinite(length)) return view;
    const clamped = clampMidiLength(length);
    let changed = false;
    const next = view.notes.map((n) => {
      if (n.id !== id) return n;
      if (n.length === clamped) return n;
      changed = true;
      return { ...n, length: clamped };
    });
    return changed ? { ...view, notes: next } : view;
  });
}

/** Immutably delete a note by ID. */
export function deleteNote(track: MidiTrack, id: string): MidiTrack {
  return updateActiveChannelTrack(track, (view) => {
    const next = view.notes.filter((n) => n.id !== id);
    return next.length === view.notes.length ? view : { ...view, notes: next };
  });
}

/** Immutably update velocity for all notes matching the provided IDs. */
export function setVelocity(track: MidiTrack, ids: readonly string[], velocity: number): MidiTrack {
  return updateActiveChannelTrack(track, (view) => {
    if (!Number.isFinite(velocity) || ids.length === 0) return view;
    const idSet = new Set(ids);
    const clamped = clampMidiVelocity(velocity);
    let changed = false;
    const next = view.notes.map((n) => {
      if (!idSet.has(n.id) || n.velocity === clamped) return n;
      changed = true;
      return { ...n, velocity: clamped };
    });
    return changed ? { ...view, notes: next } : view;
  });
}

/** Return all notes starting within toleranceMs of targetTime. */
export function notesAtX(notes: readonly MidiNote[], targetTime: number, toleranceMs: number): MidiNote[] {
  if (!Number.isFinite(targetTime) || !Number.isFinite(toleranceMs) || toleranceMs < 0) return [];
  return notes.filter((n) => Math.abs(n.time - targetTime) <= toleranceMs);
}

const VALID_TIMBRES: ReadonlySet<string> = new Set<MidiTimbreId>([
  'piano',
  'acoustic-guitar',
  'electric-guitar',
  'violin',
  'custom',
]);
const VALID_BUILTIN_TIMBRES: ReadonlySet<string> = new Set<BuiltinMidiTimbreId>([
  'piano',
  'acoustic-guitar',
  'electric-guitar',
  'violin',
]);
const VALID_EXPORT_MODES: ReadonlySet<string> = new Set<MidiExportMode>(['mount', 'free-slot']);
const VALID_BANKS: ReadonlySet<string> = new Set<MidiMountBank>(['auto', 'normal', 'soft', 'drum']);
const VALID_NAMES: ReadonlySet<string> = new Set<MidiMountName>(['hitnormal', 'hitwhistle', 'hitfinish', 'hitclap']);

function sanitizeNotesList(rawNotes: unknown): MidiNote[] {
  const seenIds = new Set<string>();
  const notes: MidiNote[] = [];
  if (Array.isArray(rawNotes)) {
    for (const item of rawNotes) {
      if (notes.length >= MAX_MIDI_NOTES) break;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const n = normalizeNote(item as MidiNote);
      if (!n || seenIds.has(n.id)) continue;
      seenIds.add(n.id);
      notes.push(n);
    }
  }
  return sortMidiNotes(notes);
}

/** Rebuild a sanitized MidiTrack from untrusted persisted JSON. */
export function parseMidiTrack(raw: unknown): MidiTrack {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return cloneDefaultMidiTrack();
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return cloneDefaultMidiTrack();

  const legacyBuiltinTimbre: BuiltinMidiTimbreId =
    typeof obj.timbre === 'string' && VALID_BUILTIN_TIMBRES.has(obj.timbre)
      ? (obj.timbre as BuiltinMidiTimbreId)
      : 'piano';
  const exportMode: MidiExportMode =
    typeof obj.exportMode === 'string' && VALID_EXPORT_MODES.has(obj.exportMode)
      ? (obj.exportMode as MidiExportMode)
      : DEFAULT_MIDI_TRACK.exportMode;
  const mountBank: MidiMountBank =
    typeof obj.mountBank === 'string' && VALID_BANKS.has(obj.mountBank)
      ? (obj.mountBank as MidiMountBank)
      : DEFAULT_MIDI_TRACK.mountBank;
  const mountName: MidiMountName =
    typeof obj.mountName === 'string' && VALID_NAMES.has(obj.mountName)
      ? (obj.mountName as MidiMountName)
      : DEFAULT_MIDI_TRACK.mountName;
  const laneVisible = typeof obj.laneVisible === 'boolean' ? obj.laneVisible : DEFAULT_MIDI_TRACK.laneVisible;
  const laneHeight =
    typeof obj.laneHeight === 'number' && Number.isFinite(obj.laneHeight)
      ? clampLaneHeight(obj.laneHeight)
      : DEFAULT_MIDI_TRACK.laneHeight;
  const muted = typeof obj.muted === 'boolean' ? obj.muted : DEFAULT_MIDI_TRACK.muted;

  if (Array.isArray(obj.channels)) {
    const seenChannelIds = new Set<string>();
    const channels: MidiSynthChannel[] = [];
    for (const rawCh of obj.channels) {
      if (channels.length >= MAX_SYNTH_CHANNELS) break;
      if (typeof rawCh !== 'object' || rawCh === null || Array.isArray(rawCh)) continue;
      const chObj = rawCh as Record<string, unknown>;
      const rawTimbre =
        typeof chObj.timbre === 'string' && VALID_TIMBRES.has(chObj.timbre)
          ? (chObj.timbre as MidiTimbreId)
          : 'piano';
      const validCustom = rawTimbre === 'custom' ? sanitizeCustomSample(chObj.customSample) : null;
      const chTimbre: MidiTimbreId = rawTimbre === 'custom' && validCustom ? 'custom' : (isBuiltinMidiTimbre(rawTimbre) ? rawTimbre : 'piano');
      let chId =
        typeof chObj.id === 'string' && chObj.id.length > 0 && !seenChannelIds.has(chObj.id)
          ? chObj.id
          : createMidiChannelId();
      while (seenChannelIds.has(chId)) chId = createMidiChannelId();
      seenChannelIds.add(chId);
      const rawName = typeof chObj.name === 'string' ? stripControlChars(chObj.name).trim().slice(0, MAX_SYNTH_NAME_LEN) : '';
      const defaultName = validCustom
        ? nextAvailableBaseName(channels, validCustom.name)
        : nextAvailableSynthName(channels, chTimbre);
      channels.push({
        id: chId,
        name: rawName || defaultName,
        timbre: chTimbre,
        ...(validCustom ? { customSample: validCustom } : {}),
        enabled: typeof chObj.enabled === 'boolean' ? chObj.enabled : true,
        notes: sanitizeNotesList(chObj.notes),
        mix: chObj.mix !== undefined ? sanitizeMidiMix(chObj.mix, RAW_MIDI_MIX) : cloneMidiMix(RAW_MIDI_MIX),
      });
    }
    const rawActiveId = typeof obj.activeChannelId === 'string' ? obj.activeChannelId : null;
    const base: MidiTrack = {
      version: 1,
      timbre: legacyBuiltinTimbre,
      notes: [],
      exportMode,
      mountBank,
      mountName,
      laneVisible,
      laneHeight,
      muted,
    };
    return withSyncedActiveChannel(base, channels, rawActiveId);
  }

  return {
    version: 1,
    timbre: legacyBuiltinTimbre,
    notes: sanitizeNotesList(obj.notes),
    exportMode,
    mountBank,
    mountName,
    laneVisible,
    laneHeight,
    muted,
  };
}
