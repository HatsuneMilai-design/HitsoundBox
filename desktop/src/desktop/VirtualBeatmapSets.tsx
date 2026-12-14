import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BeatmapSetGroup } from './tauriApi';

import { beatmapSetAt, beatmapSetOffsets } from './beatmapSetWindow';

export function VirtualBeatmapSets({ sets, expanded, children }: {
  sets: readonly BeatmapSetGroup[];
  expanded: ReadonlySet<string>;
  children: (group: BeatmapSetGroup, firstY: number, lastY: number, focusedDifficulty: number | null) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 768 });
  const [focused, setFocused] = useState<{ key: string; difficulty: number | null } | null>(null);
  const offsets = useMemo(() => beatmapSetOffsets(sets, expanded), [sets, expanded]);
  useLayoutEffect(() => {
    const el = root.current?.parentElement;
    if (!el) return;
    const measure = () => setView(old => old.top === el.scrollTop && old.height === el.clientHeight ? old : { top: el.scrollTop, height: el.clientHeight });
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => { el.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, []);
  const first = Math.min(Math.max(0, sets.length - 1), beatmapSetAt(offsets, Math.max(0, view.top - 500)));
  const last = Math.min(sets.length, beatmapSetAt(offsets, view.top + view.height + 500) + 1);
  const indices = Array.from({ length: Math.max(0, last - first) }, (_, n) => first + n);
  const focusIndex = useMemo(() => focused === null ? -1 : sets.findIndex(set => set.setKey === focused?.key), [sets, focused]);
  if (focusIndex >= 0) {
    for (let i = Math.max(0, focusIndex - 1); i <= Math.min(sets.length - 1, focusIndex + 1); i++) {
      if (i < first || i >= last) indices.push(i);
    }
  }
  return <div ref={root} className="hsb-bml-tree" style={{ height: offsets[offsets.length - 1] + 24 }}>
    {indices.sort((a, b) => a - b).map(i => <div className="hsb-bml-virtual-row" key={sets[i].setKey}
      style={{ top: offsets[i] }} onFocusCapture={e => {
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-difficulty-index]')?.dataset.difficultyIndex;
        setFocused({ key: sets[i].setKey, difficulty: key === undefined ? null : Number(key) });
      }}
      onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null); }}>
      {children(sets[i], view.top - 84 - offsets[i] - 94, view.top + view.height + 84 - offsets[i] - 94,
        focusIndex < 0 ? null : i === focusIndex ? focused?.difficulty ?? 0
          : i === focusIndex - 1 ? sets[i].difficultyCount - 1 : i === focusIndex + 1 ? 0 : null)}
    </div>)}
  </div>;
}
