import { isValidElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { LiveTopBarControl, type LiveTopBarControlProps } from '@/editor/live/LiveTopBarControl';

const state = vi.hoisted(() => vi.fn((value: unknown) => [value, vi.fn()]));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: state,
  useRef: (value: unknown) => ({ current: value }),
  useEffect: () => {},
  useSyncExternalStore: () => [],
}));
vi.mock('@/editor/useViewportPopup', () => ({ useViewportPopup: vi.fn() }));
vi.mock('@/editor/editorModal', () => ({ EDITOR_MODAL_ATTR: 'data-modal', useModalEscape: vi.fn() }));

function reclaimButton(node: ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(reclaimButton).find(Boolean);
  if (!isValidElement<{ 'data-testid'?: string; onClick?: () => void; children?: ReactNode }>(node)) return;
  return node.props['data-testid'] === 'live-reclaim-btn' ? node.props.onClick : reclaimButton(node.props.children);
}

function clickReclaim(onRejoinRoom?: (code: string) => void) {
  const joinRoom = vi.fn();
  state.mockReturnValueOnce([true, vi.fn()]); // open popover
  const button = reclaimButton(LiveTopBarControl({
    session: { joinRoom } as unknown as LiveTopBarControlProps['session'],
    snapshot: { phase: 'closed', closedReason: 'replaced', code: 'abc123', participants: [] } as unknown as LiveTopBarControlProps['snapshot'],
    chatVisible: false, onToggleChatVisible: vi.fn(), onRejoinRoom,
  }));
  expect(button).toBeDefined();
  button!();
  return joinRoom;
}

it('lets the editor guard cancel a reclaim without joining behind it', () => {
  const guard = vi.fn();
  const joinRoom = clickReclaim(guard);
  expect(guard).toHaveBeenCalledExactlyOnceWith('abc123');
  expect(joinRoom).not.toHaveBeenCalled();
});

it('still reclaims directly for old callers without a guard', () => {
  expect(clickReclaim()).toHaveBeenCalledExactlyOnceWith('abc123');
});
