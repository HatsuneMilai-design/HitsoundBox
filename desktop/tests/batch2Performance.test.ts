import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { FrameGate } from '@/editor/core/frameGate';

it('suspends the timing panel when the desktop editor is inactive or closed', () => {
  const source = readFileSync(new URL('../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  expect(source.slice(source.indexOf('<TimingPointsPanel'), source.indexOf('rows=', source.indexOf('<TimingPointsPanel'))))
    .toContain("visible={editorActive && panelPlace(shownLayout, 'timing') !== 'closed'}");
});

it('shares the frame gate without losing the next eligible frame', () => {
  const gate = new FrameGate();
  expect(gate.shouldDraw('a', 0)).toBe(true);
  expect(gate.evaluate('b', 4, 16)).toBe('throttled');
  expect(gate.evaluate('b', 16, 16)).toBe('draw');
});
