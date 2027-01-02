import { isValidElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { formatLiveLatency, getLiveLatencyLevel, normalizeLiveLatencyMs } from '@/editor/live/liveLatency';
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

describe('liveLatency', () => {
  it.each([
    [0, 'good'], [79, 'good'], [79.5, 'warn'], [80, 'warn'],
    [180, 'warn'], [180.5, 'bad'], [181, 'bad'],
  ] as const)('classifies %s ms as %s after rounding', (ms, level) => {
    expect(getLiveLatencyLevel(ms)).toBe(level);
  });

  it('rounds and clamps samples, capping only the displayed value', () => {
    expect(normalizeLiveLatencyMs(-3)).toBe(0);
    expect(formatLiveLatency(-3)).toBe('0ms');
    expect(normalizeLiveLatencyMs(9999.7)).toBe(10000);
    expect(formatLiveLatency(9999)).toBe('9999ms');
    expect(formatLiveLatency(10000)).toBe('>9999ms');
  });

  it.each([NaN, Infinity, -Infinity])('rejects %s', ms => {
    expect(normalizeLiveLatencyMs(ms)).toBeNull();
  });
});

type ElementProps = { 'data-testid'?: string; children?: ReactNode; className?: string };

function findByTestId(node: ReactNode, id: string): ElementProps | undefined {
  if (Array.isArray(node)) return node.map(child => findByTestId(child, id)).find(Boolean);
  if (!isValidElement<ElementProps>(node)) return;
  return node.props['data-testid'] === id ? node.props : findByTestId(node.props.children, id);
}

function renderControl(phase: LiveTopBarControlProps['snapshot']['phase'], latencyMs: number | null, open = true) {
  state.mockReturnValueOnce([open, vi.fn()]);
  const tree = LiveTopBarControl({
    session: {} as LiveTopBarControlProps['session'],
    snapshot: { phase, latencyMs, participants: [] } as unknown as LiveTopBarControlProps['snapshot'],
    chatVisible: false,
    onToggleChatVisible: vi.fn(),
  });
  const panel = findByTestId(tree, 'live-popover');
  expect(Boolean(panel)).toBe(open);
  return {
    pill: findByTestId(findByTestId(tree, 'live-status-pill')?.children, 'live-latency-pill'),
    detail: findByTestId(panel?.children, 'live-latency-popover'),
  };
}

describe('LiveTopBarControl latency', () => {
  it('shows the badge with the panel collapsed', () => {
    expect(renderControl('connected', 0, false).pill?.children).toBe('0ms');
  });

  it.each([
    [79, '79ms', 'good'], [80, '80ms', 'warn'], [180, '180ms', 'warn'],
    [181, '181ms', 'bad'], [10000, '>9999ms', 'bad'],
  ] as const)('shows %s ms in the pill and expanded panel', (ms, text, level) => {
    const { pill, detail } = renderControl('connected', ms);
    for (const element of [pill, detail]) {
      expect(element?.children).toBe(text);
      expect(element?.className).toContain(`is-${level}`);
    }
  });

  it.each([null, NaN, Infinity])('shows 测速中… only in the panel for %s', ms => {
    const { pill, detail } = renderControl('connected', ms);
    expect(pill).toBeUndefined();
    expect(detail?.children).toBe('测速中…');
  });

  it.each(['reconnecting', 'closed'] as const)('hides even a stale reading while %s', phase => {
    const { pill, detail } = renderControl(phase, 42);
    expect(pill).toBeUndefined();
    expect(detail).toBeUndefined();
  });
});
