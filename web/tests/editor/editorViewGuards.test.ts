import { describe, expect, it, vi } from 'vitest';
import {
  createWindowFileDropGuards,
  executeApprovedMapsetToolsApply,
  type ApprovedMapsetToolsPreview,
} from '@/editor/editorViewGuards';

describe('Web EditorView window file drag/drop fallback guard (A27)', () => {
  it('prevents default on unhandled file dragover and drop, and clears drop state on drop', () => {
    const clearDrop = vi.fn();
    const { onDragOver, onDrop } = createWindowFileDropGuards(clearDrop);

    const fileDragOver = {
      dataTransfer: { types: ['Files'], files: [] },
      preventDefault: vi.fn(),
    } as unknown as DragEvent;
    onDragOver(fileDragOver);
    expect(fileDragOver.preventDefault).toHaveBeenCalledTimes(1);

    const textDragOver = {
      dataTransfer: { types: ['text/plain'], files: [] },
      preventDefault: vi.fn(),
    } as unknown as DragEvent;
    onDragOver(textDragOver);
    expect(textDragOver.preventDefault).not.toHaveBeenCalled();

    const fileDrop = {
      dataTransfer: { types: ['Files'], files: [{}] },
      preventDefault: vi.fn(),
    } as unknown as DragEvent;
    onDrop(fileDrop);
    expect(fileDrop.preventDefault).toHaveBeenCalledTimes(1);
    expect(clearDrop).toHaveBeenCalledTimes(1);

    const textDrop = {
      dataTransfer: { types: ['text/plain'], files: [] },
      preventDefault: vi.fn(),
    } as unknown as DragEvent;
    onDrop(textDrop);
    expect(textDrop.preventDefault).not.toHaveBeenCalled();
    expect(clearDrop).toHaveBeenCalledTimes(1);
  });
});

describe('Web EditorView mascotPreviewRef preservation on applyEdit failure (A15 X02)', () => {
  it('preserves mascotPreviewRef when apply throws or returns ok=false with unchanged context, allowing retry', async () => {
    const proposal = { id: 'p1', title: 'edit', summary: [], operations: [] } as never;
    const previewRef: { current: ApprovedMapsetToolsPreview | null } = {
      current: { proposal, context: 'ctx-1' },
    };
    const applyingRef = { current: false };
    let currentCtx = 'ctx-1';

    // 1) Transient throw -> preview authorization must NOT be cleared
    await expect(
      executeApprovedMapsetToolsApply({
        proposal,
        previewRef,
        applyingRef,
        getCurrentContext: () => currentCtx,
        runApply: async () => {
          throw new Error('transient IDB error');
        },
        onSuccess: vi.fn(),
      }),
    ).rejects.toThrow('transient IDB error');
    expect(previewRef.current).toEqual({ proposal, context: 'ctx-1' });
    expect(applyingRef.current).toBe(false);

    // 2) Returning ok=false while context unchanged -> preview authorization still preserved
    const failRes = await executeApprovedMapsetToolsApply({
      proposal,
      previewRef,
      applyingRef,
      getCurrentContext: () => currentCtx,
      runApply: async () => ({ result: { ok: false as const, error: 'temporary busy' }, rollbackRecord: null }),
      onSuccess: vi.fn(),
    });
    expect(failRes.ok).toBe(false);
    expect(previewRef.current).toEqual({ proposal, context: 'ctx-1' });

    // 3) Retry succeeds -> consumes previewRef and calls onSuccess
    const onSuccess = vi.fn();
    const okRes = await executeApprovedMapsetToolsApply({
      proposal,
      previewRef,
      applyingRef,
      getCurrentContext: () => currentCtx,
      runApply: async () => ({
        result: { ok: true as const, summary: [], rollbackToken: { id: 'rb1', label: 'rb' } },
        rollbackRecord: { id: 'rb1' },
      }),
      onSuccess,
    });
    expect(okRes.ok).toBe(true);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(previewRef.current).toBeNull();

    // 4) Second click after success is rejected because authorization was consumed
    const secondClick = await executeApprovedMapsetToolsApply({
      proposal,
      previewRef,
      applyingRef,
      getCurrentContext: () => currentCtx,
      runApply: vi.fn(),
      onSuccess: vi.fn(),
    });
    expect(secondClick.ok).toBe(false);

    // 5) Failure when context mutated mid-flight clears stale previewRef
    previewRef.current = { proposal, context: 'ctx-1' };
    const staleRes = await executeApprovedMapsetToolsApply({
      proposal,
      previewRef,
      applyingRef,
      getCurrentContext: () => currentCtx,
      runApply: async () => {
        currentCtx = 'ctx-2';
        return { result: { ok: false as const, error: 'stale' }, rollbackRecord: null };
      },
      onSuccess: vi.fn(),
    });
    expect(staleRes.ok).toBe(false);
    expect(previewRef.current).toBeNull();
  });
});
