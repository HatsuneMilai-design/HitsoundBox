import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { createLatestRequest } from './latestRequest';

/** One request sequence per panel. Late mutations always reload the current filters. */
export function useAdminQuery<T>(query: () => Promise<T>, delay = 0) {
  const [filter, setFilter] = useState({ query });
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<((background: boolean) => Promise<void>) | null>(null);

  // Reset before rendering the new filter, including its debounce interval.
  if (filter.query !== query) {
    setFilter({ query });
    setData(null);
    setError('');
    setLoading(true);
  }

  useEffect(() => {
    const latest = createLatestRequest();
    let disposed = false;
    let hasResult = false;
    const run = async (background: boolean) => {
      clearTimeout(timer);
      // A live refresh can supersede the initial load. It owns that load's feedback too.
      const foreground = !background || !hasResult;
      if (foreground) {
        setLoading(true);
        setError('');
      }
      try {
        const result = await latest.run(() => query());
        if (!result.current || disposed) return;
        hasResult = true;
        setData(result.value);
        setError('');
      } catch (e) {
        if (disposed) return;
        const message = e instanceof Error ? e.message : '加载失败';
        setError(message);
        if (foreground) toast.error(message);
      }
      setLoading(false);
    };
    const timer = setTimeout(() => void run(false), delay);
    current.current = run;
    return () => {
      disposed = true;
      clearTimeout(timer);
      latest.cancel();
      current.current = null;
    };
  }, [query, delay]);

  const load = useCallback(() => current.current?.(false), []);
  const refresh = useCallback(() => current.current?.(true), []);
  return { data, loading, error, load, refresh };
}
