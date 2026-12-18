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
export const OBJECT_SNAP_THRESHOLD_PX = 11;

export interface ObjectSnapSource {
  time: number;
  endTime: number;
  object: {
    kind: 'circle' | 'slider' | 'spinner';
    spanCount?: number;
  };
}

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

/**
 * Collect sorted, deduplicated hit-object playable node timestamps (circle starts,
 * slider heads/repeats/tails, and spinner starts/ends) within [t0 - padMs, t1 + padMs].
 */
export function collectObjectSnapTimes(
  objects: readonly ObjectSnapSource[],
  t0: number,
  t1: number,
  padMs = 80,
): number[] {
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || objects.length === 0) return [];
  const pad = Math.max(0, Number.isFinite(padMs) ? padMs : 0);
  const minT = Math.min(t0, t1) - pad;
  const maxT = Math.max(t0, t1) + pad;
  const raw: number[] = [];

  const pushIfInRange = (t: number) => {
    if (Number.isFinite(t) && t >= minT && t <= maxT) {
      raw.push(t);
    }
  };

  for (const d of objects) {
    if (!Number.isFinite(d.time)) continue;
    const endTime = Number.isFinite(d.endTime) ? Math.max(d.time, d.endTime) : d.time;
    if (endTime < minT || d.time > maxT) continue;

    if (d.object.kind === 'slider') {
      const spanCount = Math.max(1, Math.round(d.object.spanCount ?? 1));
      const duration = Math.max(0, endTime - d.time);
      pushIfInRange(d.time);
      for (let i = 0; i < spanCount; i++) {
        pushIfInRange(d.time + (duration * (i + 1)) / spanCount);
      }
    } else if (d.object.kind === 'spinner') {
      pushIfInRange(d.time);
      if (endTime > d.time) {
        pushIfInRange(endTime);
      }
    } else {
      pushIfInRange(d.time);
    }
  }

  if (raw.length === 0) return [];
  raw.sort((a, b) => a - b);

  const deduped: number[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    if (raw[i] - deduped[deduped.length - 1] > 0.5) {
      deduped.push(raw[i]);
    }
  }
  return deduped;
}

/**
 * Find the closest candidate timestamp within `thresholdPx` horizontal pixels of `rawTime`.
 * Returns `null` when no candidate is close enough or viewport parameters are invalid.
 */
export function findNearestObjectSnapTime(
  rawTime: number,
  candidates: readonly number[],
  start: number,
  end: number,
  width: number,
  thresholdPx = OBJECT_SNAP_THRESHOLD_PX,
): number | null {
  if (
    !Number.isFinite(rawTime) ||
    !(end > start) ||
    !(width > 0) ||
    !Number.isFinite(thresholdPx) ||
    thresholdPx < 0 ||
    candidates.length === 0
  ) {
    return null;
  }

  const cursorX = timeToX(rawTime, start, end, width);
  const pixelEps = 1e-6;
  let bestTime: number | null = null;
  let bestDist = Infinity;

  for (const cand of candidates) {
    if (!Number.isFinite(cand)) continue;
    const dist = Math.abs(timeToX(cand, start, end, width) - cursorX);
    if (dist <= thresholdPx + pixelEps && dist < bestDist) {
      bestDist = dist;
      bestTime = cand;
    }
  }
  return bestTime;
}

/** Resolve a note start time, preferring an active object-timeline snap over grid snapping. */
export function resolveSnappedNoteTime(
  rawTime: number,
  gridSnap: (t: number) => number,
  objectSnapTime: number | null,
): number {
  if (objectSnapTime !== null && Number.isFinite(objectSnapTime)) {
    return Math.max(0, objectSnapTime);
  }
  return snapNoteTime(rawTime, gridSnap);
}

/** Resolve a note duration from an end time, preferring an active object-timeline snap over grid snapping. */
export function resolveSnappedNoteLength(
  startTime: number,
  rawEndTime: number,
  gridSnap: (t: number) => number,
  minLengthMs: number,
  objectSnapTime: number | null,
): number {
  if (objectSnapTime !== null && Number.isFinite(objectSnapTime)) {
    return clampMidiLength(Math.max(Math.max(1, minLengthMs), objectSnapTime - startTime));
  }
  return snapNoteLength(startTime, rawEndTime, gridSnap, minLengthMs);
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
