import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MapsetToolsDialog } from '@/editor/MapsetToolsDialog';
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

describe('desktop MapsetToolsDialog modeless window', () => {
  it('docks right, clamps bounds, and enforces resize minimums', () => {
    const rect = defaultMapsetToolsRect(1280, 720);
    expect(rect).toEqual({
      x: 1280 - MAPSET_TOOLS_DEFAULT_WIDTH - 16,
      y: MAPSET_TOOLS_DEFAULT_TOP,
      w: MAPSET_TOOLS_DEFAULT_WIDTH,
      h: MAPSET_TOOLS_DEFAULT_HEIGHT,
    });

    const collapsed = clampMapsetToolsRect({ x: 100, y: 700, w: 440, h: 560 }, 1280, 760, true);
    expect(collapsed.y).toBe(760 - MAPSET_TOOLS_COLLAPSED_HEIGHT - MAPSET_TOOLS_EDGE_MARGIN);

    const shrunk = computeResizedMapsetToolsRect(rect, 'nw', 500, 500, 1280, 720);
    expect(shrunk.w).toBe(MAPSET_TOOLS_MIN_WIDTH);
    expect(shrunk.h).toBe(MAPSET_TOOLS_MIN_HEIGHT);
    expect(shrunk.x + shrunk.w).toBe(rect.x + rect.w);
    expect(shrunk.y + shrunk.h).toBe(rect.y + rect.h);
  });

  it('renders non-modal window markup with collapse control and 8 resize handles', () => {
    const html = renderToStaticMarkup(
      createElement(MapsetToolsDialog, {
        open: true,
        onClose: vi.fn(),
        currentDifficultyVersion: 'Normal',
        difficulties: [{ id: 'd1', version: 'Normal', mode: 0, isCurrent: true }],
        issues: [
          {
            kind: 'overlapping-green-lines',
            signature: 'gl-1',
            summary: '存在重叠绿线',
            count: 1,
            firstTimeMs: 5000,
          },
        ],
        editMode: 'sound',
        selectedCount: 0,
        liveReadOnly: false,
        onJumpToIssue: vi.fn(),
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

    expect(html).toContain('hsb-mt-window');
    expect(html).toContain('aria-modal="false"');
    expect(html).not.toContain('data-editor-modal');
    expect(html).not.toContain('hsb-mt-backdrop');
    expect(html).toContain('aria-label="折叠图集工具与自检"');
    expect((html.match(/hsb-mt-resize-handle/g) ?? []).length).toBe(8);
  });
});
