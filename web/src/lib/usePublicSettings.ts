/**
 * Phase I2: React hook over fetchPublicSettings (memoized in api.ts).
 * Returns null while loading; consumers treat null as "all features on".
 */
import { useEffect, useState } from 'react';
import { fetchPublicSettings } from '@/lib/api';
import type { PublicSettings } from '@/types';

export function usePublicSettings(): PublicSettings | null {
  const [s, setS] = useState<PublicSettings | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchPublicSettings().then((v) => !cancelled && setS(v));
    return () => {
      cancelled = true;
    };
  }, []);
  return s;
}
