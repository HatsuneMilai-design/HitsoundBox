import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  acquireActiveDragCursor,
  CUSTOM_CURSOR_VARS,
  installCustomCursorVars,
  normalizeDragCursorKind,
} from '@/lib/customCursors';

function createFakeElement() {
  const props = new Map<string, string>();
  const dataset: Record<string, string> = {};
  return {
    dataset,
    style: {
      setProperty: (k: string, v: string) => props.set(k, v),
      getProperty: (k: string) => props.get(k),
    },
    props,
  } as unknown as HTMLElement & { props: Map<string, string> };
}

describe('customCursors', () => {
  it('generates valid 32x32 osu!lazer pink/white SVG hardware cursors for pointer and drag states', () => {
    const entries = Object.entries(CUSTOM_CURSOR_VARS);
    expect(entries.length).toBeGreaterThanOrEqual(15);

    for (const [name, value] of entries) {
      expect(value).toContain('url("data:image/svg+xml,');
      const encoded = value.slice(value.indexOf(',') + 1, value.indexOf('")'));
      const svg = decodeURIComponent(encoded);
      expect(svg).toContain('width="32" height="32"');
      expect(svg).toMatch(/stroke="#(ff66ab|ff86c0|e84290)"/);
      if (
        name === '--hsb-cursor-default' ||
        name === '--hsb-cursor-hover' ||
        name === '--hsb-cursor-pressed' ||
        name === '--hsb-cursor-grab' ||
        name === '--hsb-cursor-grabbing'
      ) {
        expect(value).toMatch(/\) 4 4, (default|pointer)$/);
        expect(svg).toContain('stroke-width="1.55"');
      } else if (name === '--hsb-cursor-rotate' || name === '--hsb-cursor-rotate-active') {
        const active = name === '--hsb-cursor-rotate-active';
        expect(value.endsWith(active ? ') 16 16, grabbing' : ') 16 16, grab')).toBe(true);
        expect(svg).toContain('stroke-width="1.45"');
        expect(svg.includes('scale(0.92)')).toBe(active);
      } else {
        expect(value).toMatch(/\) 16 16, (text|ew-resize|ns-resize|nwse-resize|nesw-resize)$/);
        expect(svg).toContain('stroke-width="1.45"');
      }
    }

    expect(CUSTOM_CURSOR_VARS['--hsb-cursor-grab']).toBe(CUSTOM_CURSOR_VARS['--hsb-cursor-default']);
    expect(CUSTOM_CURSOR_VARS['--hsb-cursor-grabbing']).toBe(CUSTOM_CURSOR_VARS['--hsb-cursor-pressed']);
  });

  it('generates matching 32x32 I-beam text cursors for hover and pressed states', () => {
    const textHover = CUSTOM_CURSOR_VARS['--hsb-cursor-text'];
    const textPressed = CUSTOM_CURSOR_VARS['--hsb-cursor-text-pressed'];

    expect(textHover).toMatch(/\) 16 16, text$/);
    const hoverSvg = decodeURIComponent(textHover.slice(textHover.indexOf(',') + 1, textHover.indexOf('")')));
    expect(hoverSvg).toContain('width="32" height="32"');
    expect(hoverSvg).toContain('stroke="#ff66ab"');
    expect(hoverSvg).not.toContain('scale(0.92)');

    expect(textPressed).toMatch(/\) 16 16, text$/);
    const pressedSvg = decodeURIComponent(
      textPressed.slice(textPressed.indexOf(',') + 1, textPressed.indexOf('")')),
    );
    expect(pressedSvg).toContain('width="32" height="32"');
    expect(pressedSvg).toContain('stroke="#e84290"');
    expect(pressedSvg).toContain('scale(0.92)');
  });

  it('installs all cursor CSS variables on the target root element', () => {
    const root = createFakeElement();
    installCustomCursorVars(root);
    for (const [name, value] of Object.entries(CUSTOM_CURSOR_VARS)) {
      expect(root.props.get(name)).toBe(value);
    }
  });

  it('normalizes col/row resize aliases to canonical drag cursor kinds', () => {
    expect(normalizeDragCursorKind('col-resize')).toBe('ew-resize');
    expect(normalizeDragCursorKind('ew-resize')).toBe('ew-resize');
    expect(normalizeDragCursorKind('row-resize')).toBe('ns-resize');
    expect(normalizeDragCursorKind('ns-resize')).toBe('ns-resize');
    expect(normalizeDragCursorKind('nwse-resize')).toBe('nwse-resize');
    expect(normalizeDragCursorKind('nesw-resize')).toBe('nesw-resize');
    expect(normalizeDragCursorKind('rotate')).toBe('rotate');
    expect(normalizeDragCursorKind('grab')).toBe('grab');
    expect(normalizeDragCursorKind('grabbing')).toBe('grabbing');
    expect(normalizeDragCursorKind('pointer')).toBeNull();
    expect(normalizeDragCursorKind(null)).toBeNull();
  });

  it('manages active drag cursor stack with nested, out-of-order, and idempotent release', () => {
    const root = createFakeElement();
    const releaseOuter = acquireActiveDragCursor('col-resize', root);
    expect(root.dataset.hsbDragCursor).toBe('ew-resize');

    const releaseInner = acquireActiveDragCursor('row-resize', root);
    expect(root.dataset.hsbDragCursor).toBe('ns-resize');

    // Releasing outer first keeps inner active until inner is also released
    releaseOuter();
    expect(root.dataset.hsbDragCursor).toBe('ns-resize');

    // Idempotent second release of outer is a no-op
    releaseOuter();
    expect(root.dataset.hsbDragCursor).toBe('ns-resize');

    releaseInner();
    expect(root.dataset.hsbDragCursor).toBeUndefined();

    // Unsupported cursor returns no-op without mutating dataset
    const noop = acquireActiveDragCursor('default', root);
    expect(root.dataset.hsbDragCursor).toBeUndefined();
    noop();
    expect(root.dataset.hsbDragCursor).toBeUndefined();
  });

  it('guards native resize fallbacks so custom drag cursors work independently of the main cursor toggle', () => {
    const css = readFileSync(new URL('../../packages/shared/src/styles/customCursors.css', import.meta.url), 'utf8');
    for (const kind of ['ew-resize', 'ns-resize', 'nwse-resize', 'nesw-resize']) {
      expect(css).toContain(
        `html:not([data-custom-cursor="true"]):not([data-custom-drag-cursor="true"]) [data-hsb-cursor="${kind}"]`,
      );
      expect(css).toContain(
        `html:not([data-custom-cursor="true"]):not([data-custom-drag-cursor="true"])[data-hsb-drag-cursor="${kind}"]`,
      );
    }
  });
});

it('requires a local press for every text cursor variant', () => {
  const css = readFileSync(new URL('../../packages/shared/src/styles/customCursors.css', import.meta.url), 'utf8');
  expect(css).not.toContain('data-custom-cursor-pressed');
  const rule = css.split('cursor: var(--hsb-cursor-text-pressed')[0].split('}').at(-1)!;
  expect(rule.match(/^\)\[data-hsb-cursor-pressed="true"\]/gm)).toHaveLength(2);
});
