// 固定行高虚拟列表（2026-10-08 性能整改）：自身即滚动容器，只渲染可见行 + 预留，
// 窗口计算见 virtualWindow.ts。行内容需严格等于 rowHeight（外层包一层定高 div）。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { buildRowOffsets, computeVariableVirtualWindow, computeVirtualWindow } from './virtualWindow';

export function VirtualList<T>(props: {
  items: readonly T[];
  rowHeight: number | ((item: T, index: number) => number);
  getKey: (item: T) => string;
  renderRow: (item: T) => ReactNode;
  className?: string;
  testId?: string;
  overscan?: number;
}) {
  const { items, rowHeight } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setViewportHeight(el.clientHeight);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 列表换了（切分类 / 新搜索结果）：浏览器会钳制 scrollTop 但未必发 scroll 事件，按 DOM 实值同步。
  useLayoutEffect(() => {
    if (ref.current) setScrollTop(ref.current.scrollTop);
  }, [items]);

  const variableOffsets = useMemo(
    () => (typeof rowHeight === 'function' ? buildRowOffsets(items.map((item, i) => rowHeight(item, i))) : null),
    [items, rowHeight],
  );

  const w = variableOffsets
    ? computeVariableVirtualWindow({
        scrollTop,
        viewportHeight,
        offsets: variableOffsets.offsets,
        totalHeight: variableOffsets.totalHeight,
        overscan: props.overscan,
      })
    : computeVirtualWindow({
        scrollTop,
        viewportHeight,
        rowHeight: rowHeight as number,
        count: items.length,
        overscan: props.overscan,
      });

  return (
    <div ref={ref} className={props.className} data-testid={props.testId} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
      {w.padTop > 0 && <div style={{ height: w.padTop }} />}
      {items.slice(w.start, w.end).map((item, localIdx) => {
        const idx = w.start + localIdx;
        const itemHeight = variableOffsets
          ? variableOffsets.offsets[idx + 1] - variableOffsets.offsets[idx]
          : (rowHeight as number);
        return (
          <div key={props.getKey(item)} style={{ height: itemHeight, boxSizing: 'border-box' }}>
            {props.renderRow(item)}
          </div>
        );
      })}
      {w.padBottom > 0 && <div style={{ height: w.padBottom }} />}
    </div>
  );
}
