// 细分线快速加 / 删红绿线的「+ / −」小浮窗（2026-10-09 用户要求；位置用户定：时间轴下边缘外、正对细分线）。
// 时间轴每帧上报命中（timeline/quickTiming.ts QuickAddHit，经 store），这里只重渲染自己：
// - 光标在同一条细分线上停 150ms 才出现（划过波形不闪）；已出现时换线立刻跟过去；
// - 「+」离时间轴下边缘 QUICK_ADD_GAP_PX，这段间距算在浮窗里（透明可悬停）；光标离开时间轴给 150ms 宽限；
//   指在「+」上时一直保留并展开菜单；
// - 细分线上（附近没有红绿线）→ 「+」，展开「红线 / 绿线」，点 → onAdd（EditorView 加线并打开该线的编辑浮窗）；
// - 靠近红 / 绿线 → 「−」对准那条线本身（2026-10-09 用户定，不看细分线），展开「删除红线 / 删除绿线」，点 → onRemove（一步撤销）。

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ValueStore } from './core/valueStore';
import { QUICK_ADD_GAP_PX, type QuickAddHit, type QuickTimingKind } from './timeline/quickTiming';

const DWELL_MS = 150;
const GRACE_MS = 150;

export interface QuickTimingAddProps {
  store: ValueStore<QuickAddHit | null>;
  onAdd: (kind: QuickTimingKind, hit: QuickAddHit) => void;
  onRemove: (kind: QuickTimingKind, hit: QuickAddHit) => void;
  /** 引导演示（2026-10-11）：在这个位置固定显示「+」并展开菜单，不可点；null / 缺省 = 正常。 */
  demo?: { x: number; y: number } | null;
}

const KINDS: { kind: QuickTimingKind; label: string; colour: string }[] = [
  { kind: 'red', label: '红线', colour: '#ff6666' },
  { kind: 'green', label: '绿线', colour: '#66cc66' },
];

export function QuickTimingAdd({ store, onAdd, onRemove, demo }: QuickTimingAddProps) {
  const hit = useSyncExternalStore(store.subscribe, store.get);
  const [shown, setShown] = useState<QuickAddHit | null>(null);
  const [hovering, setHovering] = useState(false);
  const shownRef = useRef(shown);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (hit) {
      // 已经出现 → 下一拍就跟到新线；第一次出现要停够 DWELL_MS
      timer.current = setTimeout(() => setShown(hit), shownRef.current ? 0 : DWELL_MS);
    } else if (!hovering) {
      timer.current = setTimeout(() => setShown(null), GRACE_MS);
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [hit, hovering]);

  const view: QuickAddHit | null = demo
    ? { mode: 'add', time: 0, matchMs: 0, targets: { red: null, green: null }, x: demo.x, y: demo.y, minX: -Infinity, maxX: Infinity }
    : shown;
  if (!view || view.x < view.minX || view.x > view.maxX) return null;
  const removing = view.mode === 'remove';
  const items = removing ? KINDS.filter((k) => view.targets[k.kind]) : KINDS;
  const expanded = demo ? true : hovering;

  return (
    <div
      className={`fixed z-50 flex -translate-x-1/2 flex-col items-center${demo ? ' pointer-events-none' : ''}`}
      style={{ left: view.x, top: view.y, paddingTop: QUICK_ADD_GAP_PX }}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
      data-testid="quick-timing-add"
      data-mode={removing ? 'remove' : 'add'}
      data-tour={demo ? 'editor-quick-timing' : undefined}
    >
      <div
        className={`anim-pop flex h-[18px] w-[18px] items-center justify-center rounded-full border text-[14px] leading-none shadow-md shadow-black/60 transition-colors ${
          expanded ? 'border-[#ff66ab] bg-[#ff66ab] text-black' : 'border-[#ff66ab] bg-[#151322] text-[#ff66ab]'
        }`}
        aria-hidden
      >
        {removing ? '−' : '+'}
      </div>
      {expanded && (
        <div
          className="anim-menu mt-1 flex gap-1 rounded-md border border-[#2f2c49] bg-[#151322] p-1 shadow-xl shadow-black/60"
          style={{ transformOrigin: 'top center' }}
          role="menu"
        >
          {items.map(({ kind, label, colour }) => (
            <button
              key={kind}
              role="menuitem"
              className="flex h-7 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[12px] text-zinc-200 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] active:scale-95"
              onClick={() => {
                setShown(null);
                setHovering(false);
                if (demo || !shown) return;
                (removing ? onRemove : onAdd)(kind, shown);
              }}
              data-testid={removing ? `quick-timing-remove-${kind}` : `quick-timing-${kind}`}
            >
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: colour }} />
              {removing ? `删除${label}` : label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
