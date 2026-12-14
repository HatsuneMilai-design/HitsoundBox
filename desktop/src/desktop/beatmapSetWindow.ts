import type { BeatmapSetGroup } from './tauriApi';

// The set row occupies 92px. Expanded children have 38px rows, 4px gaps and 6px padding.
// Keep these in sync with the border-box rules in LocalBeatmapLibraryPage.css.
export function beatmapSetOffsets(sets: readonly BeatmapSetGroup[], expanded: ReadonlySet<string>) {
  const offsets = [0];
  for (const set of sets) {
    const n = set.difficultyCount;
    offsets.push(offsets[offsets.length - 1] + 94 + (expanded.has(set.setKey) ? 6 + n * 38 + Math.max(0, n - 1) * 4 : 0));
  }
  return offsets;
}

export function beatmapSetAt(offsets: readonly number[], y: number) {
  let lo = 0, hi = offsets.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const DIFFICULTY_STRIDE = 42;
export const difficultyTop = (index: number) => index * DIFFICULTY_STRIDE;
export const difficultyListHeight = (count: number) => Math.max(0, count * DIFFICULTY_STRIDE - 4);

/** Only mount children intersecting the overscan window, plus keyboard focus and its immediate neighbours. */
export function difficultyWindow(count: number, from: number, to: number, focused: number | null): number[] {
  const first = Math.max(0, Math.min(count, Math.floor(from / DIFFICULTY_STRIDE)));
  const last = Math.max(first, Math.min(count, Math.ceil(to / DIFFICULTY_STRIDE)));
  const rows = Array.from({ length: last - first }, (_, i) => first + i);
  if (focused !== null) {
    for (let i = Math.max(0, focused - 1); i <= Math.min(count - 1, focused + 1); i++) {
      if (i < first || i >= last) rows.push(i);
    }
    rows.sort((a, b) => a - b);
  }
  return rows;
}

/** All catalog requests, including refreshes after a background scan, use the same creator filter. */
export function catalogExpression(query: string, myMapsOnly: boolean, username: string): string {
  const base = query.trim();
  const creator = myMapsOnly && username.replaceAll('"', '').trim();
  return creator ? [base, `creator="${creator}"!`].filter(Boolean).join(' ') : base;
}

export function catalogAppendDecision(previous: { length: number; signature: string; revision: number },
  incoming: { offset: number; signature: string; revision: number }): 'append' | 'restart' | 'stale' {
  if (previous.signature !== incoming.signature || previous.length !== incoming.offset) return 'stale';
  return previous.revision === incoming.revision ? 'append' : 'restart';
}
