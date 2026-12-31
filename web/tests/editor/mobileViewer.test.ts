// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MOBILE_EDITOR_LANDSCAPE_QUERY,
  MOBILE_EDITOR_VIEWER_QUERY,
  mobileEditorLandscapeEnabled,
  mobileEditorViewerEnabled,
} from '../../src/editor/layout/mobileViewer';
import { DockWorkspace } from '../../src/editor/layout/DockWorkspace';
import { DEFAULT_LAYOUT, PANEL_IDS, type PanelId } from '../../src/editor/layout/panelLayout';

const editorViewPath = resolve(import.meta.dirname, '../../src/editor/EditorView.tsx');
const mobileCssPath = resolve(import.meta.dirname, '../../src/editor/ui/mobileViewer.css');
const lazerCssPath = resolve(import.meta.dirname, '../../src/styles/lazer.css');

function stubMatchMedia(matches: boolean | null, targetQuery: string = MOBILE_EDITOR_VIEWER_QUERY) {
  if (matches === null) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined });
    return;
  }
  const fn = vi.fn().mockImplementation((query: string) => ({
    matches: query === targetQuery ? matches : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: fn });
  return fn;
}

describe('mobileViewer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    stubMatchMedia(false);
  });

  it('evaluates MOBILE_EDITOR_VIEWER_QUERY safely across matchMedia states', () => {
    expect(MOBILE_EDITOR_VIEWER_QUERY).toBe(
      '(max-width: 599px), ((hover: none) and (pointer: coarse) and (max-height: 500px))',
    );
    stubMatchMedia(null);
    expect(mobileEditorViewerEnabled()).toBe(false);

    const matchFn = stubMatchMedia(true);
    expect(mobileEditorViewerEnabled()).toBe(true);
    expect(matchFn).toHaveBeenCalledWith(MOBILE_EDITOR_VIEWER_QUERY);

    stubMatchMedia(false);
    expect(mobileEditorViewerEnabled()).toBe(false);
  });

  it('evaluates MOBILE_EDITOR_LANDSCAPE_QUERY safely across matchMedia states', () => {
    expect(MOBILE_EDITOR_LANDSCAPE_QUERY).toBe(
      '(hover: none) and (pointer: coarse) and (max-height: 500px) and (min-width: 560px)',
    );
    stubMatchMedia(null);
    expect(mobileEditorLandscapeEnabled()).toBe(false);

    const matchFn = stubMatchMedia(true, MOBILE_EDITOR_LANDSCAPE_QUERY);
    expect(mobileEditorLandscapeEnabled()).toBe(true);
    expect(matchFn).toHaveBeenCalledWith(MOBILE_EDITOR_LANDSCAPE_QUERY);

    stubMatchMedia(false, MOBILE_EDITOR_LANDSCAPE_QUERY);
    expect(mobileEditorLandscapeEnabled()).toBe(false);
  });

  it('hides mascot overlays in mobile landscape and avoids duplicate transport safe-area padding', () => {
    const lazerCss = readFileSync(lazerCssPath, 'utf8');
    const landscapeIdx = lazerCss.indexOf('@media (hover: none) and (pointer: coarse) and (max-height: 500px)');
    expect(landscapeIdx).toBeGreaterThan(-1);
    expect(lazerCss.slice(landscapeIdx)).toContain(':root .hsb-mascot-collapsed-pill');
    expect(lazerCss.slice(landscapeIdx)).toContain('display: none !important');
    expect(lazerCss).toContain(':root:has(.editor-view[data-mobile-viewer][data-mobile-landscape]) .hsb-mascot-collapsed-pill');

    const mobileCss = readFileSync(mobileCssPath, 'utf8');
    expect(mobileCss).toContain('[data-mobile-viewer][data-mobile-landscape]');
    expect(mobileCss).toContain("[data-tour='editor-playfield'] canvas");
    expect(mobileCss).toContain('pointer-events: none;');
    expect(mobileCss).not.toContain("[data-testid='playfield-wrap'] canvas {\n  pointer-events: none;");
    expect(mobileCss).toContain('[data-mobile-chrome-hidden]');
    expect(mobileCss).toContain('.editor-mobile-fullscreen-btn');
    expect(mobileCss).toContain('.editor-mobile-reveal-btn');
    expect(mobileCss.match(/env\(safe-area-inset-bottom/g) ?? []).toHaveLength(1);

    const editorViewSource = readFileSync(editorViewPath, 'utf8');
    expect(editorViewSource).toContain('data-mobile-chrome-hidden');
    expect(editorViewSource).toContain('mobileFullscreenOwned');
    expect(editorViewSource).toContain('mobileLandscapeActiveRef');
    expect(editorViewSource).toContain('openMenuRef');
    expect(editorViewSource).toContain('onPointerMove');
    expect(editorViewSource).toContain('mobile-fullscreen-btn');
    expect(editorViewSource).toContain('mobile-landscape-reveal-btn');
  });

  it('keeps child canvas nodes mounted when hidePanels toggles across breakpoints in touch mode', () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const origResizeObserver = globalThis.ResizeObserver;
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    try {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      const panels = Object.fromEntries(
        PANEL_IDS.map((id) => [id, createElement('div', { 'data-panel-content': id }, id)]),
      ) as unknown as Record<PanelId, ReactNode>;
      const canvasNode = document.createElement('canvas');

      function CanvasChild() {
        return createElement('div', {
          'data-testid': 'canvas-host',
          ref: (el: HTMLDivElement | null) => {
            if (el && !el.contains(canvasNode)) el.appendChild(canvasNode);
          },
        });
      }

      const renderWith = (hidePanels: boolean) => {
        act(() => {
          root.render(
            createElement(DockWorkspace, {
              layout: DEFAULT_LAYOUT,
              dispatch: () => {},
              hidePanels,
              panels,
              children: createElement(CanvasChild),
            }),
          );
        });
        expect(container.querySelector('[data-testid="dock-workspace"]')?.getAttribute('data-layout')).toBe(hidePanels ? 'viewer' : 'desktop');
        expect(container.querySelector('[data-testid="compact-panels"]')).toBeNull();
        expect(container.querySelector('[data-testid="dock-left"]') === null).toBe(hidePanels);
        expect(container.querySelector('[data-testid="dock-right"]') === null).toBe(hidePanels);
      };

      renderWith(true);
      expect(canvasNode.isConnected).toBe(true);
      const hostAfterFirst = container.querySelector('[data-testid="canvas-host"]');

      renderWith(false);
      expect(canvasNode.isConnected).toBe(true);
      expect(container.querySelector('[data-testid="canvas-host"]')).toBe(hostAfterFirst);

      renderWith(true);
      expect(canvasNode.isConnected).toBe(true);
      expect(container.querySelector('[data-testid="canvas-host"]')).toBe(hostAfterFirst);

      act(() => {
        root.unmount();
      });
    } finally {
      globalThis.ResizeObserver = origResizeObserver;
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: origMatchMedia });
    }
  });

  it('imports mobileViewer.css after EditorTheme.css in EditorView and keeps required viewer rules', () => {
    const editorViewSource = readFileSync(editorViewPath, 'utf8');
    expect(editorViewSource.indexOf('./ui/mobileViewer.css')).toBeGreaterThan(
      editorViewSource.indexOf('./ui/EditorTheme.css'),
    );

    const css = readFileSync(mobileCssPath, 'utf8');
    expect(css).toContain("[data-testid='editor-stage']");
    expect(css).toContain('border-radius: var(--ed-radius-panel, 14px)');
    expect(css).toContain(".editor-timeline-row");
    expect(css).toContain("[data-testid='tool-rail']");
    expect(css).toContain('.editor-stop-button');
    expect(css).toContain('.editor-loop-button');
    expect(css).toContain('.live-topbar-group');
    expect(css).toContain('.editor-menubar .editor-anchored-menu');
    expect(css).toContain('pointer-events: auto');
  });

  it('hides dock columns, compact panels, and floating cards when hidePanels is true', () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const origResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    try {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      const panels = Object.fromEntries(
        PANEL_IDS.map((id) => [id, createElement('div', { 'data-panel-content': id }, id)]),
      ) as unknown as Record<PanelId, ReactNode>;

      act(() => {
        root.render(
          createElement(DockWorkspace, {
            layout: {
              ...DEFAULT_LAYOUT,
              docks: { left: ['sounds'], right: ['hitsound'] },
              floating: ['samples'],
            },
            dispatch: () => {},
            hidePanels: true,
            panels,
            children: createElement('div', { 'data-testid': 'viewer-child' }, 'stage'),
          }),
        );
      });

      const workspace = container.querySelector('[data-testid="dock-workspace"]');
      expect(workspace?.getAttribute('data-layout')).toBe('viewer');
      expect(container.querySelector('[data-testid="editor-stage"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="viewer-child"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="dock-left"]')).toBeNull();
      expect(container.querySelector('[data-testid="dock-right"]')).toBeNull();
      expect(container.querySelector('[data-testid="compact-panels"]')).toBeNull();
      expect(container.querySelector('[data-floating]')).toBeNull();

      act(() => {
        root.unmount();
      });
    } finally {
      globalThis.ResizeObserver = origResizeObserver;
    }
  });
});
