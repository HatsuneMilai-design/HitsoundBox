import { expect, it } from 'vitest';
import { beatmapSetAt, beatmapSetOffsets, catalogAppendDecision, catalogExpression, difficultyWindow, difficultyListHeight } from '../src/desktop/beatmapSetWindow';
import type { BeatmapSetGroup } from '../src/desktop/tauriApi';

it('maps the viewport across collapsed and expanded groups without rendering earlier pages', () => {
  const sets = Array.from({ length: 4000 }, (_, n) => ({ setKey: String(n), difficultyCount: 2 })) as BeatmapSetGroup[];
  const offsets = beatmapSetOffsets(sets, new Set(['1']));
  expect(offsets.slice(0, 4)).toEqual([0, 94, 274, 368]);
  expect(beatmapSetAt(offsets, 273)).toBe(1);
  expect(beatmapSetAt(offsets, 274)).toBe(2);
  expect(beatmapSetAt(offsets, offsets[3999])).toBe(3999);
  expect(beatmapSetAt(offsets, 10500) - beatmapSetAt(offsets, 9000)).toBeLessThan(20);
});

it('windows a single huge expanded group and preserves the focused row and its neighbours', () => {
  const count = 12000;
  const rows = difficultyWindow(count, 240000, 241520, 2);
  expect(rows.length).toBeLessThan(43);
  expect(rows.slice(0, 3)).toEqual([1, 2, 3]);
  expect(rows).toContain(Math.floor(240000 / 42));
  expect(difficultyListHeight(count)).toBe(count * 42 - 4);
  expect(difficultyWindow(count, count * 42 - 400, count * 42 + 500, null).at(-1)).toBe(count - 1);
});

it('only appends the expected offset and query within the same catalog revision', () => {
  const previous = { length: 40, signature: 'q', revision: 1 };
  expect(catalogAppendDecision(previous, { offset: 40, signature: 'q', revision: 1 })).toBe('append');
  expect(catalogAppendDecision(previous, { offset: 40, signature: 'q', revision: 2 })).toBe('restart');
  expect(catalogAppendDecision(previous, { offset: 40, signature: 'new', revision: 2 })).toBe('stale');
  expect(catalogAppendDecision(previous, { offset: 0, signature: 'q', revision: 1 })).toBe('stale');
  expect(catalogExpression(' drum ', true, 'me')).toBe('drum creator="me"!');
  expect(catalogExpression(' drum ', true, '')).toBe('drum');
});
