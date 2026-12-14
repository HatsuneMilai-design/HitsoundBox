/**
 * useMediaQuery — 响应式断点 hook（matchMedia 监听，SSR 不友好但本应用纯客户端）。
 * 约定断点：mobile < 768px；narrow（平板/小窗）< 1024px。
 */
import { useEffect, useState } from 'react';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const fn = () => setMatches(mq.matches);
    fn();
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [query]);
  return matches;
}

/** 手机（<768px）：抽屉式侧栏、紧凑顶栏 */
export const useIsMobile = () => useMediaQuery('(max-width: 767px)');
/** 手机+平板（<1024px）：编辑器双面板改抽屉 */
export const useIsNarrow = () => useMediaQuery('(max-width: 1023px)');
