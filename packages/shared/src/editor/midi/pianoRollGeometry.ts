import {
  MAX_MIDI_PITCH,
  MIN_MIDI_PITCH,
  clampMidiLength,
  clampMidiPitch,
  type MidiNote,
} from './midiTrack';

export const MIDI_ROW_COUNT = MAX_MIDI_PITCH - MIN_MIDI_PITCH + 1;
export const DEFAULT_ROW_HEIGHT = 20;
export const RESIZE_EDGE_PX = 9;

const BLACK_KEY_CLASSES = new Set([1, 3, 6, 8, 10]);

/** Return true when the MIDI pitch corresponds to a piano black key. */
export function isBlackKey(pitch: number): boolean {
  const mod = ((Math.round(pitch) % 12) + 12) % 12;
  return BLACK_KEY_CLASSES.has(mod);
}

/** Convert a beatmap time in ms to horizontal canvas pixel X. */
export function timeToX(time: number, start: number, end: number, width: number): number {
  const span = end - start;
  if (!(span > 0) || !(width > 0)) return 0;
  return ((time - start) / span) * width;
}

/** Convert horizontal canvas pixel X to beatmap time in ms. */
export function xToTime(x: number, start: number, end: number, width: number): number {
  const span = end - start;
  if (!(span > 0) || !(width > 0)) return start;
  return start + (x / width) * span;
}

/** Convert MIDI pitch (21..108, row 0 = 108) to top pixel Y inside the viewport. */
export function pitchToY(pitch: number, scrollTop: number, rowHeight = DEFAULT_ROW_HEIGHT): number {
  return (MAX_MIDI_PITCH - clampMidiPitch(pitch)) * rowHeight - scrollTop;
}

/** Convert pixel Y inside the viewport to clamped MIDI pitch (21..108). */
export function yToPitch(y: number, scrollTop: number, rowHeight = DEFAULT_ROW_HEIGHT): number {
  if (!(rowHeight > 0)) return MAX_MIDI_PITCH;
  const row = Math.floor((y + scrollTop) / rowHeight);
  return clampMidiPitch(MAX_MIDI_PITCH - row);
}

export interface NoteHitTestOptions {
  start: number;
  end: number;
  width: number;
  scrollTop: number;
  rowHeight?: number;
  resizeEdgePx?: number;
}

export interface NoteHitResult {
  id: string;
  part: 'body' | 'resize';
}

/** Hit-test piano roll notes at (x, y), prioritizing later-drawn notes and right-edge resize handles. */
export function hitTestNote(
  notes: readonly MidiNote[],
  x: number,
  y: number,
  opts: NoteHitTestOptions,
): NoteHitResult | null {
  const rowHeight = opts.rowHeight ?? DEFAULT_ROW_HEIGHT;
  const resizeEdgePx = opts.resizeEdgePx ?? RESIZE_EDGE_PX;
  if (!(opts.width > 0) || !(opts.end > opts.start) || !(rowHeight > 0)) return null;

  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    const top = pitchToY(note.pitch, opts.scrollTop, rowHeight);
    if (y < top || y >= top + rowHeight) continue;
    const x0 = timeToX(note.time, opts.start, opts.end, opts.width);
    const x1 = timeToX(note.time + note.length, opts.start, opts.end, opts.width);
    const rectW = Math.max(6, x1 - x0);
    if (x < x0 || x > x0 + rectW) continue;
    const edge = Math.min(resizeEdgePx, Math.max(2, rectW * 0.4));
    return {
      id: note.id,
      part: x >= x0 + rectW - edge ? 'resize' : 'body',
    };
  }
  return null;
}

export interface MarqueeRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Return IDs of all notes whose rendered rectangles intersect the normalized marquee box. */
export function hitTestNotesInRect(
  notes: readonly MidiNote[],
  rect: MarqueeRect,
  opts: NoteHitTestOptions,
): string[] {
  const rowHeight = opts.rowHeight ?? DEFAULT_ROW_HEIGHT;
  if (!(opts.width > 0) || !(opts.end > opts.start) || !(rowHeight > 0)) return [];

  const minX = Math.min(rect.x0, rect.x1);
  const maxX = Math.max(rect.x0, rect.x1);
  const minY = Math.min(rect.y0, rect.y1);
  const maxY = Math.max(rect.y0, rect.y1);

  const hits: string[] = [];
  for (const note of notes) {
    const top = pitchToY(note.pitch, opts.scrollTop, rowHeight);
    if (top > maxY || top + rowHeight < minY) continue;
    const x0 = timeToX(note.time, opts.start, opts.end, opts.width);
    const x1 = timeToX(note.time + note.length, opts.start, opts.end, opts.width);
    const rectW = Math.max(6, x1 - x0);
    if (x0 > maxX || x0 + rectW < minX) continue;
    hits.push(note.id);
  }
  return hits;
}

/** Snap a candidate note start time and clamp to non-negative ms. */
export function snapNoteTime(time: number, snap: (t: number) => number): number {
  const snapped = snap(time);
  return Number.isFinite(snapped) ? Math.max(0, snapped) : Math.max(0, time);
}

/** Snap a candidate note end time and clamp resulting duration to [minLengthMs, 60000]. */
export function snapNoteLength(
  startTime: number,
  endTime: number,
  snap: (t: number) => number,
  minLengthMs: number,
): number {
  const snappedEnd = snap(endTime);
  const raw = (Number.isFinite(snappedEnd) ? snappedEnd : endTime) - startTime;
  return clampMidiLength(Math.max(Math.max(1, minLengthMs), raw));
}

export interface TimelineAlignmentRect {
  left: number;
  width: number;
}

/**
 * Project the MIDI canvas [start, end] time range so timestamps align pixel-for-pixel vertically
 * with the top TimelineCanvas when both occupy overlapping horizontal screen coordinates.
 * Falls back to centering `centerTime` inside `canvasRect` if rects are invalid or center sits outside.
 */
export function resolveAlignedTimeRange(
  centerTime: number,
  visibleDuration: number,
  canvasRect: TimelineAlignmentRect | null | undefined,
  timelineRect: TimelineAlignmentRect | null | undefined,
): { start: number; end: number } {
  const dur = Number.isFinite(visibleDuration) && visibleDuration > 0 ? visibleDuration : 6000;
  const center = Number.isFinite(centerTime) ? centerTime : 0;
  const fallback = { start: center - dur / 2, end: center + dur / 2 };

  if (
    !canvasRect ||
    !timelineRect ||
    !(canvasRect.width > 1) ||
    !(timelineRect.width > 1) ||
    !Number.isFinite(canvasRect.left) ||
    !Number.isFinite(timelineRect.left)
  ) {
    return fallback;
  }

  const tlCenterX = timelineRect.left + timelineRect.width / 2;
  if (tlCenterX < canvasRect.left || tlCenterX > canvasRect.left + canvasRect.width) {
    return fallback;
  }

  const pxPerMs = timelineRect.width / dur;
  if (!(pxPerMs > 0)) return fallback;

  return {
    start: center - (tlCenterX - canvasRect.left) / pxPerMs,
    end: center + (canvasRect.left + canvasRect.width - tlCenterX) / pxPerMs,
  };
}
