// @vitest-environment jsdom
import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { expect, it, vi } from 'vitest';
import { useAdminQuery } from '@shared/lib/useAdminQuery';

it('hides Open rows and reports a failed live refresh while Resolved is loading', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const error = vi.spyOn(toast, 'error').mockImplementation(() => 1);
  const container = document.createElement('div');
  const root = createRoot(container);
  const open = async () => 'Open report';
  let finish!: (row: string) => void;
  const resolved = vi.fn<() => Promise<string>>()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error('Refresh failed'))
    .mockResolvedValue('Resolved report');
  let panel!: ReturnType<typeof useAdminQuery<string>>;
  function Probe({ query }: { query: () => Promise<string> }) {
    const result = useAdminQuery(query, 100);
    useEffect(() => { panel = result; }, [result]);
    return result.data;
  }
  try {
    await act(async () => root.render(createElement(Probe, { query: open })));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(container.textContent).toBe('Open report');
    await act(async () => root.render(createElement(Probe, { query: resolved })));
    const duringDebounce = container.textContent;
    await act(async () => vi.advanceTimersByTimeAsync(100));
    await act(async () => { await panel.refresh(); });
    await act(async () => { finish('Late resolved report'); });
    expect(container.textContent).toBe('');
    expect(duringDebounce).toBe('');
    expect(panel.error).toBe('Refresh failed');
    expect(panel.loading).toBe(false);
    expect(error).toHaveBeenCalledWith('Refresh failed');
    await act(async () => { await panel.load(); });
    expect(container.textContent).toBe('Resolved report');
    expect(panel.error).toBe('');
  } finally {
    await act(async () => root.unmount());
    error.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
