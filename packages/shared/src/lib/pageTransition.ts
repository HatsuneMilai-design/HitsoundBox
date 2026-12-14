// 页面跳转加载动画（2026-10-09 用户要求）：跳转时整页盖一层 osu! 主题加载动画（遮罩本体在 index.html 的 #page-loader，
// 纯 HTML + CSS，第一帧就盖着首次加载）；目标页内容没加载完不关；整个过程要丝滑——
// 先淡入盖住旧页（entering）→ 盖严了才换页（swap）→ 新页报「好了」且停够最短时间（不闪）→ 中心图案放大淡出 + 整层淡出（leaving）→ idle。
// 控制器是纯逻辑（时钟 / 计时器注入，tests/pageTransition.test.ts）；下面的单例把它接到 DOM（切 data-phase，CSS 负责过渡）
// 和 React（App 按「显示中的页面」渲染，页面用 usePageReady 报自己的内容好了没有）。

import { useEffect, useSyncExternalStore } from 'react';

export type LoaderPhase = 'idle' | 'entering' | 'holding' | 'leaving';

export interface TransitionTimings {
  /** 遮罩淡入（盖严后才换页）。 */
  enterMs: number;
  /** 换页后最短停留（内容再快也停这么久，不闪）。首次打开不算。 */
  minHoldMs: number;
  /** 遮罩淡出。 */
  leaveMs: number;
  /** 最长等待：页面一直没报「好了」也退场（出错时不永远盖住）。 */
  maxWaitMs: number;
}

/** 与 index.html 里 #page-loader 的 CSS 变量缺省值一致（tests/pageLoaderAssets.test.ts）。 */
export const TRANSITION_TIMINGS: TransitionTimings = { enterMs: 220, minHoldMs: 420, leaveMs: 360, maxWaitMs: 12000 };

export interface TransitionDeps<H> {
  timings: TransitionTimings;
  now: () => number;
  schedule: (fn: () => void, ms: number) => H;
  cancel: (handle: H) => void;
  onPhase: (phase: LoaderPhase) => void;
  /** 换页：App 改渲染 key 对应的页面；epoch = 这次换页的编号（页面报「好了」时带上）。 */
  onSwap: (key: string, epoch: number) => void;
}

export class PageTransition<H = unknown> {
  phase: LoaderPhase = 'holding';
  /** 正在显示的页面。 */
  displayed: string;
  /** 换页编号：启动 = 0，每换一次 +1；旧页的「好了」不算数。 */
  epoch = 0;
  private target: string;
  private ready = false;
  /** 换页时刻（最短停留从这里算）；启动 = −∞（首次打开不额外停留）。 */
  private holdStart = Number.NEGATIVE_INFINITY;
  private phaseTimer: H | null = null;
  private waitTimer: H | null = null;
  private readonly deps: TransitionDeps<H>;

  constructor(initial: string, deps: TransitionDeps<H>) {
    this.deps = deps;
    this.displayed = initial;
    this.target = initial;
    this.armMaxWait();
  }

  /** 跳到 key 页。 */
  navigate(key: string): void {
    if (key === this.target) return; // idle 时 target 即正在显示的页
    this.target = key;
    switch (this.phase) {
      case 'entering':
        return; // 淡入结束时换到最新目标
      case 'holding':
        this.swap();
        return;
      default:
        this.clearPhaseTimer();
        this.setPhase('entering');
        this.phaseTimer = this.deps.schedule(() => {
          this.phaseTimer = null;
          this.swap();
        }, this.deps.timings.enterMs);
    }
  }

  /** 页面报「内容好了」（epoch 须是当前这次换页的）。 */
  markReady(epoch: number): void {
    if (epoch !== this.epoch || this.phase !== 'holding' || this.ready) return;
    this.ready = true;
    const wait = Math.max(0, this.holdStart + this.deps.timings.minHoldMs - this.deps.now());
    if (wait === 0) this.leave();
    else {
      this.clearPhaseTimer();
      this.phaseTimer = this.deps.schedule(() => {
        this.phaseTimer = null;
        this.leave();
      }, wait);
    }
  }

  private swap(): void {
    this.clearPhaseTimer();
    this.displayed = this.target;
    this.epoch += 1;
    this.ready = false;
    this.holdStart = this.deps.now();
    if (this.phase !== 'holding') this.setPhase('holding');
    this.armMaxWait();
    this.deps.onSwap(this.displayed, this.epoch);
  }

  private leave(): void {
    if (this.phase !== 'holding') return;
    this.clearPhaseTimer();
    if (this.waitTimer !== null) this.deps.cancel(this.waitTimer);
    this.waitTimer = null;
    this.setPhase('leaving');
    this.phaseTimer = this.deps.schedule(() => {
      this.phaseTimer = null;
      this.setPhase('idle');
    }, this.deps.timings.leaveMs);
  }

  private armMaxWait(): void {
    if (this.waitTimer !== null) this.deps.cancel(this.waitTimer);
    const epoch = this.epoch;
    this.waitTimer = this.deps.schedule(() => {
      this.waitTimer = null;
      if (this.epoch === epoch) this.leave();
    }, this.deps.timings.maxWaitMs);
  }

  private clearPhaseTimer(): void {
    if (this.phaseTimer !== null) this.deps.cancel(this.phaseTimer);
    this.phaseTimer = null;
  }

  private setPhase(p: LoaderPhase): void {
    this.phase = p;
    this.deps.onPhase(p);
  }
}

// ---- 单例：接 DOM（#page-loader）与 React ----

interface Shown {
  key: string;
  epoch: number;
}

let controller: PageTransition<ReturnType<typeof setTimeout>> | null = null;
let shown: Shown = { key: '', epoch: 0 };
const listeners = new Set<() => void>();

function ensureController(initialKey: string): PageTransition<ReturnType<typeof setTimeout>> {
  if (controller) return controller;
  const el = typeof document !== 'undefined' ? document.getElementById('page-loader') : null;
  if (el) {
    el.setAttribute('data-js', ''); // 脚本接管：撤掉 CSS 兜底隐藏
    el.style.setProperty('--pl-enter', `${TRANSITION_TIMINGS.enterMs}ms`);
    el.style.setProperty('--pl-leave', `${TRANSITION_TIMINGS.leaveMs}ms`);
  }
  shown = { key: initialKey, epoch: 0 };
  controller = new PageTransition(initialKey, {
    timings: TRANSITION_TIMINGS,
    now: () => performance.now(),
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (h) => clearTimeout(h),
    onPhase: (p) => {
      if (!el) return;
      el.dataset.phase = p;
      el.setAttribute('aria-hidden', p === 'idle' ? 'true' : 'false');
    },
    onSwap: (key, epoch) => {
      shown = { key, epoch };
      for (const l of listeners) l();
    },
  });
  return controller;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getShown = () => shown;
const getEpoch = () => shown.epoch;

/**
 * App 用：routeKey = 地址对应的页面；返回「正在显示的页面」（淡入期间仍是旧页，盖严后才换）。
 * 首次调用建立单例（首屏页面 = routeKey）。
 */
export function usePageTransition(routeKey: string): Shown {
  ensureController(routeKey);
  const s = useSyncExternalStore(subscribe, getShown, getShown);
  useEffect(() => {
    ensureController(routeKey).navigate(routeKey);
  }, [routeKey]);
  return s;
}

/** 页面用：自己的内容好了（数据到了 / 出错了）→ ready = true；遮罩据此退场。 */
export function usePageReady(ready: boolean): void {
  const epoch = useSyncExternalStore(subscribe, getEpoch, getEpoch);
  useEffect(() => {
    if (ready) controller?.markReady(epoch);
  }, [ready, epoch]);
}
