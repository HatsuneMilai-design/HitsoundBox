import type { MapsetToolsApplyResult, MapsetToolsProposal } from './beatmap/mapsetToolsTypes';

export interface ApprovedMapsetToolsPreview {
  proposal: MapsetToolsProposal;
  context: string;
}

/**
 * Window-level fallback listeners preventing unhandled file drags/drops
 * outside editor drop targets from navigating the browser away.
 */
export function createWindowFileDropGuards(clearDrop: () => void): {
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
} {
  return {
    onDragOver(e: DragEvent) {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
      }
    },
    onDrop(e: DragEvent) {
      if (
        e.dataTransfer &&
        (Array.from(e.dataTransfer.types).includes('Files') || e.dataTransfer.files.length > 0)
      ) {
        e.preventDefault();
        clearDrop();
      }
    },
  };
}

/**
 * Applies a previously previewed mascot edit proposal while preserving
 * `previewRef` across transient failures/throws (A15 X02) so the user can
 * retry without re-previewing, while still consuming it on success or
 * invalidating it if the beatmap context changed mid-flight.
 */
export async function executeApprovedMapsetToolsApply<TRecord>(opts: {
  proposal: MapsetToolsProposal;
  previewRef: { current: ApprovedMapsetToolsPreview | null };
  applyingRef: { current: boolean };
  getCurrentContext: () => string;
  runApply: (isCurrent: () => boolean) => Promise<{
    result: MapsetToolsApplyResult;
    rollbackRecord?: TRecord | null;
  }>;
  onSuccess: (result: Extract<MapsetToolsApplyResult, { ok: true }>, rollbackRecord?: TRecord | null) => void;
}): Promise<MapsetToolsApplyResult> {
  if (opts.applyingRef.current) {
    return { ok: false as const, error: '正在应用修改，请稍候。' };
  }
  const approved = opts.previewRef.current;
  if (!approved || approved.proposal !== opts.proposal || approved.context !== opts.getCurrentContext()) {
    return { ok: false as const, error: '谱面或选区已变化，请重新预览。' };
  }
  opts.applyingRef.current = true;
  try {
    const { result, rollbackRecord } = await opts.runApply(
      () => approved.context === opts.getCurrentContext(),
    );
    if (result.ok) {
      if (opts.previewRef.current === approved) opts.previewRef.current = null;
      opts.onSuccess(result, rollbackRecord);
    } else if (approved.context !== opts.getCurrentContext() && opts.previewRef.current === approved) {
      opts.previewRef.current = null;
    }
    return result;
  } catch (err) {
    if (approved.context !== opts.getCurrentContext() && opts.previewRef.current === approved) {
      opts.previewRef.current = null;
    }
    throw err;
  } finally {
    opts.applyingRef.current = false;
  }
}
