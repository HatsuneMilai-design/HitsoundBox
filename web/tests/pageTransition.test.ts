// 页面跳转加载动画（2026-10-09 用户要求：跳转时整页盖一层 osu! 主题加载动画；目标页内容没加载完不关；
// 整个过程要丝滑——不突然蹦出、也不在加载完时突然消失）。这里测过渡控制器的时间线（纯逻辑，假时钟）。

import { describe, expect, it } from 'vitest';
import { PageTransition, TRANSITION_TIMINGS, type LoaderPhase } from '@/lib/pageTransition';

const T = TRANSITION_TIMINGS;

function harness(initial = 'library') {
  let now = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const phases: LoaderPhase[] = [];
  const swaps: { key: string; epoch: number }[] = [];
  const tr = new PageTransition(initial, {
    timings: T,
    now: () => now,
    schedule: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    cancel: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    onPhase: (p) => phases.push(p),
    onSwap: (key, epoch) => swaps.push({ key, epoch }),
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift();
      now = t.at;
      t.fn();
    }
    now = end;
  };
  return { tr, phases, swaps, advance, get now() { return now; } };
}

describe('PageTransition：首次打开', () => {
  it('启动即盖住（holding）；首页内容好了立刻淡出（不额外等最短停留），淡出完 → idle', () => {
    const h = harness();
    expect(h.tr.phase).toBe('holding');
    h.tr.markReady(h.tr.epoch);
    expect(h.tr.phase).toBe('leaving');
    h.advance(T.leaveMs);
    expect(h.tr.phase).toBe('idle');
  });

  it('首页一直没好 → 最长等待后也退场（不永远盖住）', () => {
    const h = harness();
    h.advance(T.maxWaitMs - 1);
    expect(h.tr.phase).toBe('holding');
    h.advance(1);
    expect(h.tr.phase).toBe('leaving');
  });
});

describe('PageTransition：跳转', () => {
  const ready = (h: ReturnType<typeof harness>) => {
    h.tr.markReady(h.tr.epoch);
    h.advance(T.leaveMs);
  };

  it('先淡入盖住旧页（entering），盖严了才换页（swap），新页好了 + 停够最短时间才淡出', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('community');
    expect(h.tr.phase).toBe('entering');
    expect(h.swaps).toEqual([]);
    h.advance(T.enterMs);
    expect(h.tr.phase).toBe('holding');
    expect(h.swaps).toEqual([{ key: 'community', epoch: 1 }]);
    h.advance(50);
    h.tr.markReady(1); // 内容很快就好
    expect(h.tr.phase).toBe('holding'); // 不闪：停够最短时间
    h.advance(T.minHoldMs - 50 - 1);
    expect(h.tr.phase).toBe('holding');
    h.advance(1);
    expect(h.tr.phase).toBe('leaving');
    h.advance(T.leaveMs);
    expect(h.tr.phase).toBe('idle');
  });

  it('内容没加载完就一直盖着（直到最长等待）', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('editor');
    h.advance(T.enterMs + T.minHoldMs + 2000);
    expect(h.tr.phase).toBe('holding');
    h.tr.markReady(h.tr.epoch);
    expect(h.tr.phase).toBe('leaving');
  });

  it('旧页的「好了」不算数（epoch 不对）', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('community');
    h.advance(T.enterMs);
    h.tr.markReady(0);
    h.advance(T.minHoldMs + 10);
    expect(h.tr.phase).toBe('holding');
  });

  it('淡入途中又点了别的页 → 盖严后直接换到最后点的那页（只换一次）', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('community');
    h.advance(100);
    h.tr.navigate('profile');
    h.advance(T.enterMs);
    expect(h.swaps).toEqual([{ key: 'profile', epoch: 1 }]);
  });

  it('盖着等加载时又点了别的页 → 立刻换过去，重新等它好、重新算最短停留', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('community');
    h.advance(T.enterMs + 300);
    h.tr.navigate('profile');
    expect(h.swaps.at(-1)).toEqual({ key: 'profile', epoch: 2 });
    h.tr.markReady(2);
    h.advance(T.minHoldMs - 1);
    expect(h.tr.phase).toBe('holding');
    h.advance(1);
    expect(h.tr.phase).toBe('leaving');
  });

  it('淡出途中又点了别的页 → 反向淡入（不跳），之后照常换页', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('community');
    h.advance(T.enterMs);
    h.tr.markReady(1);
    h.advance(T.minHoldMs + 100); // leaving 中
    expect(h.tr.phase).toBe('leaving');
    h.tr.navigate('library');
    expect(h.tr.phase).toBe('entering');
    h.advance(T.leaveMs); // 原淡出计时器已取消，不会掉回 idle
    expect(h.tr.phase).toBe('holding');
    expect(h.swaps.at(-1)?.key).toBe('library');
  });

  it('跳到正在显示的页（idle 时）不动；同一目标重复点不重复', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('library');
    expect(h.tr.phase).toBe('idle');
    h.tr.navigate('community');
    h.tr.navigate('community');
    h.advance(T.enterMs);
    expect(h.swaps).toHaveLength(1);
  });

  it('相位按顺序上报（给遮罩切 data-phase 用）', () => {
    const h = harness();
    ready(h);
    h.tr.navigate('community');
    h.advance(T.enterMs);
    h.tr.markReady(1);
    h.advance(T.minHoldMs + T.leaveMs);
    expect(h.phases).toEqual(['leaving', 'idle', 'entering', 'holding', 'leaving', 'idle']);
  });
});
