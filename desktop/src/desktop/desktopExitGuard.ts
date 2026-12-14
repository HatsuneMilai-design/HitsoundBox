import { isTypingTarget } from '@/editor/input/shortcutManager';
import { TUTORIAL_ACTIVE_SELECTOR } from '@/lib/tutorial';

export const DESKTOP_ESCAPE_BLOCKING_SELECTOR = [
  '[data-editor-modal="true"]',
  '[data-help-dialog-active="true"]',
  TUTORIAL_ACTIVE_SELECTOR,
  '[data-hsb-select-content]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '.editor-anchored-menu',
  '.hsb-sidebar-popover',
  '.hsb-mascot-menu',
  '.hsb-mascot-settings',
  '.hsb-mascot-drawer',
  '.hsb-mascot-input-bar',
  '.live-popover',
].join(', ');

export interface DesktopEscapeGuardState {
  exitPromptOpen: boolean;
  closingInProgress: boolean;
  shortcutsModalOpen: boolean;
  loginModalOpen: boolean;
  updateModalOpen: boolean;
}

export function hasBlockingOverlayForDesktopEscape(
  state: DesktopEscapeGuardState,
  doc: Pick<ParentNode, 'querySelector'> | null | undefined = typeof document !== 'undefined' ? document : null,
): boolean {
  if (
    state.exitPromptOpen ||
    state.closingInProgress ||
    state.shortcutsModalOpen ||
    state.loginModalOpen ||
    state.updateModalOpen
  ) {
    return true;
  }
  return Boolean(doc?.querySelector(DESKTOP_ESCAPE_BLOCKING_SELECTOR));
}

export function getBlurrableTypingTarget(
  eventTarget: EventTarget | null,
  activeElement: Element | null,
): HTMLElement | null {
  const candidates = [eventTarget, activeElement];
  for (const node of candidates) {
    if (
      node instanceof HTMLElement &&
      isTypingTarget(node, 'Escape') &&
      typeof node.blur === 'function'
    ) {
      return node;
    }
  }
  return null;
}
