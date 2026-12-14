// 弹窗出场动画用的「延迟卸载」（2026-10-09 用户要求：全站瞬时弹窗都加过渡）。
// 条件渲染的弹窗一关就卸载，来不及播出场动画：这里关掉后先保留上一份内容、state = 'closed'（CSS 播出场，
// 见 src/index.css 的 anim-* 类，[data-state='closed'] 时不接收点击），POPUP_EXIT_MS 后再卸载。
// 打开 / 换内容立即生效（出场途中又打开 → 直接回到 open）。

import { useEffect, useState } from 'react';

export type PresenceState = 'open' | 'closed';

/** 出场时长（与 index.css 里 anim-* 出场动画一致或略长）。 */
export const POPUP_EXIT_MS = 150;

export interface PresenceSnapshot<T> {
  kept: T | null;
  exiting: boolean;
}

/** 纯逻辑：value 变化后的下一状态；没变化返回同一个对象。 */
export function nextPresence<T>(prev: PresenceSnapshot<T>, value: T | null): PresenceSnapshot<T> {
  if (value !== null) return prev.kept === value && !prev.exiting ? prev : { kept: value, exiting: false };
  if (prev.kept !== null && !prev.exiting) return { kept: prev.kept, exiting: true };
  return prev;
}

/**
 * 用法：const p = usePresence(report); {p.value && <Dialog data-state={p.state} report={p.value} />}
 * value 为 null / undefined / false = 关闭。
 */
export function usePresence<T>(value: T | null | undefined | false, exitMs = POPUP_EXIT_MS): { value: T | null; state: PresenceState } {
  const v = value === undefined || value === false ? null : value;
  const [snap, setSnap] = useState<PresenceSnapshot<T>>({ kept: v, exiting: false });
  const next = nextPresence(snap, v);
  // 渲染期间按新 value 调整状态（React「props 变化时调整 state」写法，不经 effect）
  if (next !== snap) setSnap(next);
  useEffect(() => {
    if (!next.exiting) return;
    const t = setTimeout(() => setSnap((s) => (s.exiting ? { kept: null, exiting: false } : s)), exitMs);
    return () => clearTimeout(t);
  }, [next.exiting, exitMs]);
  return { value: next.kept, state: next.exiting ? 'closed' : 'open' };
}
