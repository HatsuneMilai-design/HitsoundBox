// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MapsetToolsDialog } from '@/editor/MapsetToolsDialog';
import type { MapsetToolsProposal } from '../../../packages/shared/src/editor/beatmap/mapsetToolsTypes';
import {
  MAPSET_TOOLS_COLLAPSED_HEIGHT,
  MAPSET_TOOLS_DEFAULT_HEIGHT,
  MAPSET_TOOLS_DEFAULT_TOP,
  MAPSET_TOOLS_DEFAULT_WIDTH,
  MAPSET_TOOLS_EDGE_MARGIN,
  MAPSET_TOOLS_MIN_HEIGHT,
  MAPSET_TOOLS_MIN_WIDTH,
  clampMapsetToolsRect,
  computeResizedMapsetToolsRect,
  defaultMapsetToolsRect,
} from '@/editor/mapsetToolsWindowLayout';

describe('mapsetToolsWindowLayout', () => {
  it('docks right by default within viewport bounds', () => {
    const rect = defaultMapsetToolsRect(1440, 900);
    expect(rect).toEqual({
      x: 1440 - MAPSET_TOOLS_DEFAULT_WIDTH - 16,
      y: MAPSET_TOOLS_DEFAULT_TOP,
      w: MAPSET_TOOLS_DEFAULT_WIDTH,
      h: MAPSET_TOOLS_DEFAULT_HEIGHT,
    });
  });

  it('clamps gracefully on narrow and short viewports', () => {
    const rect = clampMapsetToolsRect({ x: -50, y: -20, w: 600, h: 700 }, 320, 240);
    expect(rect.x).toBe(MAPSET_TOOLS_EDGE_MARGIN);
    expect(rect.y).toBe(MAPSET_TOOLS_EDGE_MARGIN);
    expect(rect.w).toBe(320 - MAPSET_TOOLS_EDGE_MARGIN * 2);
    expect(rect.h).toBe(240 - MAPSET_TOOLS_EDGE_MARGIN * 2);
  });

  it('uses collapsed height when clamping vertical bounds', () => {
    const expanded = clampMapsetToolsRect({ x: 100, y: 700, w: 440, h: 560 }, 1280, 760, false);
    const collapsed = clampMapsetToolsRect({ x: 100, y: 700, w: 440, h: 560 }, 1280, 760, true);
    expect(expanded.y).toBe(760 - 560 - MAPSET_TOOLS_EDGE_MARGIN);
    expect(collapsed.y).toBe(760 - MAPSET_TOOLS_COLLAPSED_HEIGHT - MAPSET_TOOLS_EDGE_MARGIN);
    expect(collapsed.h).toBe(560);
  });

  it('anchors opposite edges when resizing hits min size or viewport bounds', () => {
    const start = { x: 800, y: 100, w: 440, h: 500 };

    const shrinkW = computeResizedMapsetToolsRect(start, 'w', 300, 0, 1280, 800);
    expect(shrinkW.w).toBe(MAPSET_TOOLS_MIN_WIDTH);
    expect(shrinkW.x + shrinkW.w).toBe(start.x + start.w);

    const growNW = computeResizedMapsetToolsRect(start, 'nw', -1200, -500, 1280, 800);
    expect(growNW.x).toBe(MAPSET_TOOLS_EDGE_MARGIN);
    expect(growNW.y).toBe(MAPSET_TOOLS_EDGE_MARGIN);
    expect(growNW.x + growNW.w).toBe(start.x + start.w);
    expect(growNW.y + growNW.h).toBe(start.y + start.h);

    const shrinkSE = computeResizedMapsetToolsRect(start, 'se', -500, -500, 1280, 800);
    expect(shrinkSE.x).toBe(start.x);
    expect(shrinkSE.y).toBe(start.y);
    expect(shrinkSE.w).toBe(MAPSET_TOOLS_MIN_WIDTH);
    expect(shrinkSE.h).toBe(MAPSET_TOOLS_MIN_HEIGHT);

    const growE = computeResizedMapsetToolsRect(start, 'e', 500, 0, 1280, 800);
    expect(growE.x).toBe(start.x);
    expect(growE.x + growE.w).toBe(1280 - MAPSET_TOOLS_EDGE_MARGIN);

    const fractionalNW = computeResizedMapsetToolsRect(start, 'nw', 0.5, 0.5, 1280, 800);
    expect(fractionalNW.x + fractionalNW.w).toBe(start.x + start.w);
    expect(fractionalNW.y + fractionalNW.h).toBe(start.y + start.h);
  });
});

describe('MapsetToolsDialog modeless floating window', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders without modal backdrop/attr, keeps open on issue jump, collapses, and handles scoped Escape', async () => {
    const onClose = vi.fn();
    const onJumpToIssue = vi.fn();

    await act(async () => {
      root.render(
        createElement(MapsetToolsDialog, {
          open: true,
          onClose,
          currentDifficultyVersion: 'Insane',
          difficulties: [{ id: 'd1', version: 'Insane', mode: 0, isCurrent: true }],
          issues: [
            {
              kind: 'unsnapped-objects',
              signature: 'sig-1',
              summary: '有 1 处脱拍物件',
              count: 1,
              firstTimeMs: 12345,
              firstObjectId: 'obj-1',
            },
          ],
          editMode: 'objects',
          selectedCount: 0,
          liveReadOnly: false,
          onJumpToIssue,
          onSwitchToObjectsMode: () => true,
          onPreviewProposal: async () => ({
            canApply: true,
            requiresObjectEditing: false,
            affectedDifficulties: [],
            affectedObjectCount: 0,
            warnings: [],
            focusTimeMs: null,
          }),
          onApplyProposal: async () => ({
            ok: true as const,
            summary: 'ok',
            affectedDiffCount: 0,
            rollbackToken: { id: 'rb-1', label: 'ok', createdAt: 0 },
            focusTimeMs: null,
          }),
          onRollbackEdit: async () => ({ ok: true, message: 'undone' }),
        }),
      );
    });

    const win = container.querySelector('.hsb-mt-window') as HTMLElement | null;
    expect(win).toBeTruthy();
    expect(win?.getAttribute('aria-modal')).toBe('false');
    expect(win?.hasAttribute('data-editor-modal')).toBe(false);
    expect(win?.hasAttribute('data-wheel-scroll')).toBe(true);
    expect(container.querySelector('.hsb-mt-backdrop')).toBeNull();
    expect(container.querySelectorAll('.hsb-mt-resize-handle')).toHaveLength(8);

    const jumpBtn = container.querySelector('.hsb-mt-issue-row button') as HTMLButtonElement | null;
    expect(jumpBtn).toBeTruthy();
    await act(async () => {
      jumpBtn?.focus();
      jumpBtn?.click();
    });
    expect(onJumpToIssue).toHaveBeenCalledWith(12345, 'obj-1');
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(jumpBtn);

    const collapseBtn = container.querySelector('button[aria-label="折叠图集工具与自检"]') as HTMLButtonElement | null;
    expect(collapseBtn).toBeTruthy();
    await act(async () => {
      collapseBtn?.click();
    });
    expect(container.querySelector('.hsb-mt-body')).toBeNull();
    expect(container.querySelectorAll('.hsb-mt-resize-handle')).toHaveLength(0);
    expect(container.querySelector('button[aria-label="展开图集工具与自检"]')).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      win?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('has no backdrop blur overlay in shared CSS', () => {
    const css = readFileSync(path.resolve(process.cwd(), '../packages/shared/src/editor/MapsetToolsDialog.css'), 'utf8');
    expect(css).not.toContain('.hsb-mt-backdrop');
    expect(css).not.toContain('backdrop-filter: blur(8px)');
    expect(css).toContain('.hsb-mt-window');
    expect(css).toContain('.hsb-mt-resize-handle');
  });

  it('isolates pointerId during drag, ignores transient 0x0 viewport resize, resets stale sync source, and invalidates stale preview', async () => {
    const onPreviewProposal = vi.fn(async (_proposal: MapsetToolsProposal) => ({
      canApply: true,
      requiresObjectEditing: false,
      affectedDifficulties: [],
      affectedObjectCount: 0,
      warnings: [],
      focusTimeMs: null,
    }));
    const baseProps = {
      open: true,
      onClose: vi.fn(),
      currentDifficultyVersion: 'A',
      difficulties: [
        { id: 'a', version: 'A', mode: 0, isCurrent: true },
        { id: 'b', version: 'B', mode: 0, isCurrent: false },
      ],
      issues: [
        {
          kind: 'unsnapped-objects' as const,
          signature: 'sig-1',
          summary: '有 1 处脱拍物件',
          count: 1,
          firstTimeMs: 12345,
          firstObjectId: 'obj-1',
        },
      ],
      editMode: 'objects' as const,
      selectedCount: 1,
      liveReadOnly: false,
      onJumpToIssue: vi.fn(),
      onSwitchToObjectsMode: () => true,
      onPreviewProposal,
      onApplyProposal: async () => ({
        ok: true as const,
        summary: 'ok',
        affectedDiffCount: 0,
        rollbackToken: { id: 'rb-1', label: 'ok', createdAt: 0 },
        focusTimeMs: null,
      }),
      onRollbackEdit: async () => ({ ok: true, message: 'undone' }),
    };

    const dispatchPointer = (target: EventTarget, type: string, pointerId: number, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, 'pointerId', { value: pointerId });
      target.dispatchEvent(event);
    };

    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });

    try {
      await act(async () => {
        root.render(createElement(MapsetToolsDialog, baseProps));
      });

      const win = container.querySelector('.hsb-mt-window') as HTMLElement;
      const head = container.querySelector('.hsb-mt-head') as HTMLElement;
      const initialLeft = win.style.left;
      const initialWidth = win.style.width;

      await act(async () => {
        dispatchPointer(head, 'pointerdown', 1, 900, 80);
        dispatchPointer(window, 'pointermove', 2, 100, 100);
        dispatchPointer(window, 'pointercancel', 2, 100, 100);
      });
      expect(win.style.left).toBe(initialLeft);

      await act(async () => {
        dispatchPointer(window, 'pointermove', 1, 850, 80);
        dispatchPointer(window, 'pointerup', 1, 850, 80);
      });
      expect(win.style.left).not.toBe(initialLeft);
      const draggedLeft = win.style.left;

      Object.defineProperty(window, 'innerWidth', { value: 0, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 0, configurable: true });
      await act(async () => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(win.style.width).toBe(initialWidth);
      expect(win.style.left).toBe(draggedLeft);

      const previewSnapBtn = Array.from(container.querySelectorAll('.hsb-mt-section button')).find(
        (b) => b.textContent?.includes('预览对齐'),
      ) as HTMLButtonElement | undefined;
      expect(previewSnapBtn).toBeTruthy();
      await act(async () => {
        previewSnapBtn?.click();
      });
      expect(container.querySelector('.hsb-mt-preview-box')).toBeTruthy();

      await act(async () => {
        root.render(createElement(MapsetToolsDialog, { ...baseProps, selectedCount: 2 }));
      });
      expect(container.querySelector('.hsb-mt-preview-box')).toBeNull();

      const syncTabBtn = Array.from(container.querySelectorAll('.hsb-mt-tabs button')).find(
        (b) => b.textContent?.includes('跨难度同步'),
      ) as HTMLButtonElement | undefined;
      await act(async () => {
        syncTabBtn?.click();
      });

      await act(async () => {
        root.render(
          createElement(MapsetToolsDialog, {
            ...baseProps,
            currentDifficultyVersion: 'X',
            difficulties: [
              { id: 'x', version: 'X', mode: 0, isCurrent: true },
              { id: 'y', version: 'Y', mode: 0, isCurrent: false },
            ],
          }),
        );
      });

      const previewSyncBtn = Array.from(container.querySelectorAll('.hsb-mt-foot-actions button')).find(
        (b) => b.textContent?.includes('预览变更'),
      ) as HTMLButtonElement | undefined;
      await act(async () => {
        previewSyncBtn?.click();
      });
      const submittedProposal = onPreviewProposal.mock.calls.at(-1)?.[0];
      const firstOp = submittedProposal?.operations[0];
      expect(firstOp && 'sourceDifficulty' in firstOp ? firstOp.sourceDifficulty : undefined).toBe('x');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
    }
  });
});
