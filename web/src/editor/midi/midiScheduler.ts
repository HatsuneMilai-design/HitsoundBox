import type { AudioContextLike } from '../audio/trackPlayer';
import type { EditorClockLike } from '../core/editorClock';
import type { MidiSynthMix } from './midiMixer';
import type { MidiSampler } from './midiSampler';
import type { MidiCustomSample, MidiNote, MidiTimbreId } from './midiTrack';

export type PlayableMidiNote = MidiNote & {
  timbre?: MidiTimbreId;
  customSample?: MidiCustomSample;
  channelId?: string;
  mix?: MidiSynthMix;
};

export const DEFAULT_MIDI_LOOKAHEAD_MS = 250;
const CURSOR_EPSILON_MS = 1;

export interface MidiSchedulerOptions {
  clock: EditorClockLike;
  sampler: MidiSampler;
  context: AudioContextLike;
  playbackRate?: () => number;
  getNotes?: () => readonly PlayableMidiNote[];
  isMuted?: () => boolean;
  lookaheadMs?: number;
}

function lowerBoundNotes(notes: readonly MidiNote[], targetMs: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].time <= targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function notesEqualInWindow(
  prev: readonly PlayableMidiNote[],
  next: readonly PlayableMidiNote[],
  startExclusiveMs: number,
  endInclusiveMs: number,
): boolean {
  let i = lowerBoundNotes(prev, startExclusiveMs);
  let j = lowerBoundNotes(next, startExclusiveMs);
  while (true) {
    const a = i < prev.length && prev[i].time <= endInclusiveMs ? prev[i] : null;
    const b = j < next.length && next[j].time <= endInclusiveMs ? next[j] : null;
    if (!a && !b) return true;
    if (!a || !b) return false;
    if (
      a.id !== b.id ||
      a.time !== b.time ||
      a.pitch !== b.pitch ||
      a.length !== b.length ||
      a.velocity !== b.velocity ||
      a.timbre !== b.timbre ||
      a.customSample?.id !== b.customSample?.id ||
      a.customSample?.rootNote !== b.customSample?.rootNote ||
      a.channelId !== b.channelId
    ) {
      return false;
    }
    i += 1;
    j += 1;
  }
}

export class MidiScheduler {
  private readonly clock: EditorClockLike;
  private readonly sampler: MidiSampler;
  private readonly context: AudioContextLike;
  private readonly playbackRate: () => number;
  private readonly getNotes: () => readonly PlayableMidiNote[];
  private readonly isMuted: () => boolean;
  private readonly lookaheadMs: number;
  private readonly unsubscribeClock: () => void;

  private cursor = -CURSOR_EPSILON_MS;
  private scanIndex = 0;
  private lastNow = 0;
  private lastSeekSerial: number;
  private lastPlaying: boolean;
  private hasPlayed = false;
  private pendingPausedSeek = false;
  private wasMuted = false;
  private lastNotesRef: readonly PlayableMidiNote[] | null = null;
  private trackNotes: readonly PlayableMidiNote[] = [];
  private trackMuted = false;
  private disposed = false;

  constructor(options: MidiSchedulerOptions) {
    this.clock = options.clock;
    this.sampler = options.sampler;
    this.context = options.context;
    this.playbackRate = options.playbackRate ?? (() => 1);
    this.getNotes = options.getNotes ?? (() => this.trackNotes);
    this.isMuted = options.isMuted ?? (() => this.trackMuted);
    this.lookaheadMs = options.lookaheadMs ?? DEFAULT_MIDI_LOOKAHEAD_MS;
    this.lastSeekSerial = this.clock.seekSerial ?? 0;
    this.lastPlaying = this.clock.isPlaying;
    this.hasPlayed = this.clock.isPlaying;
    this.cursor = this.clock.currentTime - CURSOR_EPSILON_MS;
    this.lastNow = this.clock.currentTime;
    this.unsubscribeClock = this.clock.subscribe(() => this.reset());
  }

  private reconcileNotesChange(
    prev: readonly PlayableMidiNote[] | null,
    next: readonly PlayableMidiNote[],
    now: number,
  ): void {
    this.lastNotesRef = next;
    if (prev && this.clock.isPlaying && !this.isMuted()) {
      const windowEnd = Math.max(this.cursor, now + this.lookaheadMs * Math.max(0.1, this.playbackRate()));
      if (!notesEqualInWindow(prev, next, now - CURSOR_EPSILON_MS, windowEnd)) {
        this.sampler.stopScheduled(20);
        this.cursor = now - CURSOR_EPSILON_MS;
      }
    }
    this.scanIndex = lowerBoundNotes(next, this.cursor);
  }

  setTrackData(notes: readonly PlayableMidiNote[], muted: boolean): void {
    const prev = this.lastNotesRef ?? this.trackNotes;
    this.trackNotes = notes;
    this.trackMuted = muted;
    if (muted) {
      this.wasMuted = true;
      this.sampler.stopScheduled(40);
      return;
    }
    if (this.clock.isPlaying && !this.disposed) {
      this.reconcileNotesChange(prev, notes, this.clock.currentTime);
    }
  }

  reset(forceRewind = false): void {
    if (this.disposed) return;
    this.sampler.stopScheduled(40);

    const seekSerial = this.clock.seekSerial ?? 0;
    const seeked = forceRewind || seekSerial !== this.lastSeekSerial;
    const resumed = !this.lastPlaying && this.clock.isPlaying;
    this.lastSeekSerial = seekSerial;
    this.lastPlaying = this.clock.isPlaying;

    if (!this.clock.isPlaying && seeked) {
      this.pendingPausedSeek = true;
    }

    const now = this.clock.currentTime;
    if (this.clock.isPlaying && (seeked || !this.hasPlayed || (resumed && this.pendingPausedSeek))) {
      this.cursor = now - CURSOR_EPSILON_MS;
      this.hasPlayed = true;
      this.pendingPausedSeek = false;
    } else {
      if (this.clock.isPlaying) this.hasPlayed = true;
      this.cursor = now;
    }

    this.lastNow = now;
    const notes = this.getNotes();
    this.lastNotesRef = notes;
    this.scanIndex = lowerBoundNotes(notes, this.cursor);
  }

  update(): void {
    if (this.disposed) return;
    const muted = this.isMuted();
    if (muted) {
      if (!this.wasMuted) {
        this.wasMuted = true;
        this.sampler.stopScheduled(40);
      }
      if (this.clock.isPlaying) {
        const now = this.clock.currentTime;
        this.cursor = now;
        this.lastNow = now;
        const notes = this.getNotes();
        this.lastNotesRef = notes;
        this.scanIndex = lowerBoundNotes(notes, this.cursor);
      }
      return;
    }
    if (this.wasMuted) {
      this.wasMuted = false;
      if (this.clock.isPlaying) {
        const now = this.clock.currentTime;
        this.cursor = now - CURSOR_EPSILON_MS;
        this.lastNow = now;
        const notes = this.getNotes();
        this.lastNotesRef = notes;
        this.scanIndex = lowerBoundNotes(notes, this.cursor);
      }
    }

    if (!this.clock.isPlaying) return;

    const now = this.clock.currentTime;
    if (now < this.lastNow - 1) {
      this.reset(true);
    }

    const notes = this.getNotes();
    if (notes !== this.lastNotesRef) {
      this.reconcileNotesChange(this.lastNotesRef, notes, now);
    }

    const rate = Math.max(0.1, this.playbackRate());
    const horizon = now + this.lookaheadMs * rate;

    while (this.scanIndex < notes.length && notes[this.scanIndex].time <= horizon) {
      const note = notes[this.scanIndex];
      this.scanIndex += 1;
      if (note.time <= this.cursor) continue;
      const when = this.context.currentTime + (note.time - now) / rate / 1000;
      void this.sampler.scheduleNote(note, when, rate, note.timbre, note.channelId, note.customSample);
    }

    if (horizon > this.cursor) {
      this.cursor = horizon;
    }
    this.lastNow = now;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeClock();
    this.sampler.stopScheduled(40);
  }
}
