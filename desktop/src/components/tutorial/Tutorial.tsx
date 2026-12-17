import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { TUTORIAL_DEMO_EVENT, TUTORIAL_FOCUS_EVENT, tutorialPanelsOf, type TutorialDemoDetail, type TutorialFocusDetail, type TutorialStep } from '@/lib/tutorial';
import { tutorialNeedsScroll, tutorialScrollBlock } from '@/lib/tutorialScroll';

/**
 * Tutorial.tsx — 自研 spotlight 引导引擎（零依赖）。
 *
 * 每步：定位所有 `[data-tour]` 目标元素（一个都找不到时重试后自动跳过，
 * 部分缺失时只聚焦找到的那些）→ 目标并集未完整出现在视口内才
 * `block:'nearest'` 最小滚动（已可见则不滚动页面）→ 取所有目标的并集，
 * SVG evenodd 路径挖出**一个**高亮洞（一步介绍多处也只用一个框）+
 * 粉色发光边框 + 说明卡片。
 *
 * 体验细节：
 *  - 卡片在上 / 下 / 左 / 右四个方向中选「视口剩余空间最大且不与目标
 *    并集重叠」的方向，保证不遮住正在介绍的目标；
 *  - 切步时洞位置、边框、卡片以同一缓动（360ms cubic-bezier(0.22,1,0.36,1)）
 *    平滑过渡：新洞从自身中心展开、消失的洞收缩回中心（不生硬跳变）；
 *  - 首步淡入、结束 / 跳过淡出；
 *  - 点击遮罩 / 高亮区域 / 卡片文字下一步，原有导航按钮独立响应；
 *  - 键盘：→ / Enter 下一步，← 上一步，Esc 跳过；焦点和输入留在引导内。
 */

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** 高亮洞向外扩的留白（px） */
const HOLE_PAD = 8;
/** 卡片与洞 / 视口边缘的间距（px） */
const CARD_GAP = 12;
/** 平滑滚动后的定位等待（ms） */
const SETTLE_MS = 380;
/** 元素找不到时的重试次数（等异步渲染，如音效列表） */
const LOCATE_RETRIES = 3;
/** 演示：等页面把临时界面渲染出来、侧栏/菜单展开动画走完再量位（ms） */
const DEMO_SETTLE_MS = 260;
/** 桌面 Keep-Alive 隐藏或退场中的槽位祖先选择器，避免命中不可见页面的元素 */
const HIDDEN_TARGET_ANCESTOR =
  '.hsb-stage-slot.is-hidden, .hsb-stage-slot.is-exiting, [hidden], [aria-hidden="true"]';

function queryVisibleTarget(selector: string): Element | null {
  for (const el of document.querySelectorAll(selector)) {
    if (el.closest(HIDDEN_TARGET_ANCESTOR)) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}
/** 洞 / 卡片位置缓动时长（ms） */
const ANIM_MS = 360;
/** 卡片位置缓动（ease-out 系 cubic-bezier，与洞动画同一曲线） */
const TRANSITION = `top ${ANIM_MS}ms cubic-bezier(0.22, 1, 0.36, 1), left ${ANIM_MS}ms cubic-bezier(0.22, 1, 0.36, 1), ` +
  `width ${ANIM_MS}ms cubic-bezier(0.22, 1, 0.36, 1), height ${ANIM_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;

/** cubic-bezier(x1,y1,x2,y2) 求值器（Newton-Raphson + 二分回退），与 CSS 同款曲线 */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sx(t) - x;
      if (Math.abs(err) < 1e-6) return sy(t);
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    while (hi - lo > 1e-6) {
      const v = sx(t);
      if (Math.abs(v - x) < 1e-6) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return sy(t);
  };
}
const ease = cubicBezier(0.22, 1, 0.36, 1);

function padRect(r: SpotlightRect): SpotlightRect {
  return {
    top: Math.max(0, r.top - HOLE_PAD),
    left: Math.max(0, r.left - HOLE_PAD),
    width: r.width + HOLE_PAD * 2,
    height: r.height + HOLE_PAD * 2,
  };
}

/** 以 rect 中心为零面积点（洞出现 / 消失的动画端点） */
function zeroAt(r: SpotlightRect): SpotlightRect {
  return { top: r.top + r.height / 2, left: r.left + r.width / 2, width: 0, height: 0 };
}

function unionRect(rs: SpotlightRect[]): SpotlightRect | null {
  if (rs.length === 0) return null;
  const l = Math.min(...rs.map((r) => r.left));
  const t = Math.min(...rs.map((r) => r.top));
  const rr = Math.max(...rs.map((r) => r.left + r.width));
  const bb = Math.max(...rs.map((r) => r.top + r.height));
  return { top: t, left: l, width: rr - l, height: bb - t };
}

/** 两组洞之间按序号插值；数量不一致时，多出的洞从 / 到自身中心零面积过渡 */
function lerpHoles(from: SpotlightRect[], to: SpotlightRect[], t: number): SpotlightRect[] {
  const n = Math.max(from.length, to.length);
  const out: SpotlightRect[] = [];
  for (let i = 0; i < n; i++) {
    const a = from[i] ?? zeroAt(to[i]);
    const b = to[i] ?? zeroAt(from[i]);
    out.push({
      top: a.top + (b.top - a.top) * t,
      left: a.left + (b.left - a.left) * t,
      width: a.width + (b.width - a.width) * t,
      height: a.height + (b.height - a.height) * t,
    });
  }
  return out;
}

/** 量取一组目标元素的并集，整体外扩留白后作为唯一高亮洞（空数组 → 无洞） */
function measureUnion(els: Element[]): SpotlightRect[] {
  const raw = els
    .filter((el) => document.contains(el))
    .map((el) => el.getBoundingClientRect())
    .map((r) => ({ top: r.top, left: r.left, width: r.width, height: r.height }));
  const u = unionRect(raw);
  return u ? [padRect(u)] : [];
}

/**
 * 卡片定位：在上 / 下 / 左 / 右中选「剩余空间最大且不与目标并集重叠」的方向；
 * 若四个方向都放不开（目标太大），退而选重叠面积最小的方向。
 */
function placeCard(
  hole: SpotlightRect,
  cw: number,
  ch: number,
  vw: number,
  vh: number,
): { top: number; left: number } {
  const clampX = (l: number) => Math.min(Math.max(l, CARD_GAP), Math.max(CARD_GAP, vw - cw - CARD_GAP));
  const clampY = (t: number) => Math.min(Math.max(t, CARD_GAP), Math.max(CARD_GAP, vh - ch - CARD_GAP));
  const cx = hole.left + hole.width / 2;
  const cy = hole.top + hole.height / 2;

  const candidates = [
    { top: hole.top + hole.height + CARD_GAP, left: clampX(cx - cw / 2), space: vh - hole.top - hole.height - CARD_GAP },
    { top: hole.top - ch - CARD_GAP, left: clampX(cx - cw / 2), space: hole.top - CARD_GAP },
    { top: clampY(cy - ch / 2), left: hole.left + hole.width + CARD_GAP, space: vw - hole.left - hole.width - CARD_GAP },
    { top: clampY(cy - ch / 2), left: hole.left - cw - CARD_GAP, space: hole.left - CARD_GAP },
  ].map((c) => ({ ...c, top: clampY(c.top), left: clampX(c.left) }));

  const overlap = (c: { top: number; left: number }) => {
    const ox = Math.max(0, Math.min(c.left + cw, hole.left + hole.width) - Math.max(c.left, hole.left));
    const oy = Math.max(0, Math.min(c.top + ch, hole.top + hole.height) - Math.max(c.top, hole.top));
    return ox * oy;
  };

  const scored = candidates.map((c) => ({ ...c, ov: overlap(c) }));
  const free = scored.filter((c) => c.ov === 0);
  const pool = free.length > 0 ? free : scored;
  pool.sort((a, b) => (free.length > 0 ? b.space - a.space : a.ov - b.ov || b.space - a.space));
  return { top: pool[0].top, left: pool[0].left };
}

export default function Tutorial({
  steps,
  onDone,
}: {
  steps: TutorialStep[];
  onDone: (completed: boolean) => void;
}) {
  const adaptDevice = useDeviceAdaptation();
  const [idx, setIdx] = useState(0);
  /** 当前渲染的洞（动画中逐帧更新） */
  const [holes, setHoles] = useState<SpotlightRect[]>([]);
  /** 目标并集（卡片定位锚点）；null = 无聚焦目标（居中卡片） */
  const [anchor, setAnchor] = useState<SpotlightRect | null>(null);
  const [cardH, setCardH] = useState(170);
  const [fadedIn, setFadedIn] = useState(false);
  const [closing, setClosing] = useState(false);

  const cardRef = useRef<HTMLDivElement>(null);
  const targetElsRef = useRef<Element[]>([]);
  const displayedRef = useRef<SpotlightRect[]>([]);
  const rafRef = useRef(0);
  const tweenRafRef = useRef(0);
  const dirRef = useRef<1 | -1>(1);
  const doneRef = useRef(false);
  const finishTimerRef = useRef<number | null>(null);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));

  const step = steps[idx];
  const adaptiveViewportWidth = adaptDevice ? viewport.width : null;
  const adaptiveViewportHeight = adaptDevice ? viewport.height : null;
  const adaptiveTarget = adaptDevice ? step?.target : null;

  // ── 洞动画：rAF 逐帧插值（与卡片 CSS transition 同一缓动曲线）────────────
  const animateTo = useCallback((to: SpotlightRect[]) => {
    cancelAnimationFrame(tweenRafRef.current);
    const from = displayedRef.current;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ANIM_MS);
      const cur = lerpHoles(from, to, ease(p));
      displayedRef.current = cur;
      setHoles(cur);
      if (p < 1) {
        tweenRafRef.current = requestAnimationFrame(tick);
      } else {
        displayedRef.current = to;
        setHoles(to);
      }
    };
    tweenRafRef.current = requestAnimationFrame(tick);
  }, []);
  useEffect(() => () => cancelAnimationFrame(tweenRafRef.current), []);

  // 首步淡入
  useEffect(() => {
    const raf = requestAnimationFrame(() => setFadedIn(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // ── 结束（完成或跳过）：先淡出，再回调卸载 ──────────────────────────────
  const finish = useCallback(
    (completed: boolean) => {
      if (doneRef.current) return;
      doneRef.current = true;
      setClosing(true);
      finishTimerRef.current = window.setTimeout(() => onDone(completed), 320);
    },
    [onDone],
  );
  const finishRef = useRef(finish);
  useEffect(() => () => {
    if (finishTimerRef.current !== null) window.clearTimeout(finishTimerRef.current);
  }, []);
  useEffect(() => {
    finishRef.current = finish;
  }, [finish]);

  // ── 前进 / 后退（越界即完成）──────────────────────────────────────────────
  const go = useCallback(
    (dir: 1 | -1) => {
      if (doneRef.current) return;
      dirRef.current = dir;
      const next = idx + dir;
      if (next >= steps.length) {
        finish(true);
        return;
      }
      if (next < 0) return;
      setIdx(next);
    },
    [idx, steps, finish],
  );
  const goRef = useRef(go);
  useEffect(() => {
    goRef.current = go;
  }, [go]);

  // ── 演示：通知页面临时调出这一步要讲的隐藏界面（「+」、菜单、拖动动画）并打开目标所在的关着的卡片，
  //    离开 / 结束就收起 ──
  const demo = closing ? null : step?.demo ?? null;
  const panelsKey = closing || !step?.target ? '' : tutorialPanelsOf(Array.isArray(step.target) ? step.target : [step.target]).join(',');
  useEffect(() => {
    const panels = (panelsKey ? panelsKey.split(',') : []) as TutorialDemoDetail['panels'];
    window.dispatchEvent(new CustomEvent<TutorialDemoDetail>(TUTORIAL_DEMO_EVENT, { detail: { demo, panels } }));
  }, [demo, panelsKey]);
  useEffect(() => () => {
    window.dispatchEvent(new CustomEvent<TutorialDemoDetail>(TUTORIAL_DEMO_EVENT, { detail: { demo: null, panels: [] } }));
  }, []);

  // ── 逐步定位：找全部目标（重试等异步渲染）→ 仅在并集不完整可见时最小滚动 ──
  useEffect(() => {
    if (!step) return;
    let cancelled = false;
    const timers: number[] = [];
    const later = (ms: number, fn: () => void) => {
      timers.push(
        window.setTimeout(() => {
          if (!cancelled) fn();
        }, ms),
      );
    };
    const cleanup = () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
    };

    const selectors = step.target
      ? Array.isArray(step.target)
        ? step.target
        : [step.target]
      : [];

    if (selectors.length === 0) {
      // 无聚焦目标：洞收缩回各自中心后消失，遮罩整屏，卡片居中
      targetElsRef.current = [];
      later(0, () => { setAnchor(null); animateTo([]); });
      return cleanup;
    }

    const locateTargets = () => selectors
      .map((s) => queryVisibleTarget(s))
      .filter((el): el is Element => el !== null);
    const measure = () => {
      // 等待滚动时响应式工作区可能已换槽位，必须重新查询而不是量旧的脱离DOM元素。
      if (adaptDevice) targetElsRef.current = locateTargets();
      return measureUnion(targetElsRef.current);
    };

    const show = (els: Element[]) => {
      targetElsRef.current = els;
      const rs0 = measureUnion(els);
      const u = rs0[0];
      // measureUnion 会把洞裁到视口内，不能用它判断「目标是否完整可见」：
      // 目标顶部在视口上方时，裁切后的 top=0 会让旧逻辑误判为已可见，于是不滚动。
      const rawUnion = unionRect(els.map((el) => {
        const rect = el.getBoundingClientRect();
        return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
      }));
      const paddedRaw = rawUnion ? {
        top: rawUnion.top - HOLE_PAD,
        left: rawUnion.left - HOLE_PAD,
        width: rawUnion.width + HOLE_PAD * 2,
        height: rawUnion.height + HOLE_PAD * 2,
      } : null;
      const fullyVisible = paddedRaw !== null && !tutorialNeedsScroll(paddedRaw, window.innerWidth, window.innerHeight);
      if (fullyVisible) {
        // 目标已完整可见：不滚动页面，直接量位
        setAnchor(u);
        animateTo(rs0);
      } else {
        // 目标不完整可见：高目标从顶部对齐，普通目标最小滚动；滚动稳定后再量位
        els[0].scrollIntoView({
          block: rawUnion ? tutorialScrollBlock(rawUnion, window.innerHeight) : 'nearest',
          inline: 'nearest',
          behavior: 'smooth',
        });
        later(SETTLE_MS, () => {
          const rs = measure();
          setAnchor(rs[0] ?? null);
          animateTo(rs);
        });
      }
    };

    const tryLocate = (attempt: number) => {
      // 小屏只展示一个编辑面板，先请求页面切换，再沿现有重试流程等待目标挂载。
      if (adaptDevice) window.dispatchEvent(new CustomEvent<TutorialFocusDetail>(TUTORIAL_FOCUS_EVENT, { detail: { targets: selectors } }));
      const els = locateTargets();
      // 找到几个亮几个（文案提到的元素部分缺失时降级，不丢整步）
      if (els.length > 0) {
        show(els);
        return;
      }
      // 元素全部未渲染（如列表仍在加载）或被布局隐藏：重试后沿当前方向跳过
      if (attempt < LOCATE_RETRIES && !cancelled) {
        later(400, () => tryLocate(attempt + 1));
        return;
      }
      goRef.current(dirRef.current);
    };
    // 演示界面要等页面渲染出来（菜单还有展开动画）再量位
    if (step.demo) later(DEMO_SETTLE_MS, () => tryLocate(0));
    else tryLocate(0);

    return cleanup;
  }, [idx, step, animateTo, adaptDevice, adaptiveViewportWidth, adaptiveViewportHeight]);

  // ── resize / 任意容器 scroll（capture）→ rAF 节流重算洞位置 ─────────────
  useEffect(() => {
    const remeasure = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        // 旋转后旧槽位会卸载，但面板portal仍保留；重新找当前槽位的目标，不沿用旧DOM。
        if (adaptDevice) {
          const selectors = adaptiveTarget ? Array.isArray(adaptiveTarget) ? adaptiveTarget : [adaptiveTarget] : [];
          const els = selectors.map((s) => queryVisibleTarget(s)).filter((el): el is Element => el !== null);
          if (els.length) targetElsRef.current = els;
        }
        const rs = measureUnion(targetElsRef.current);
        if (rs.length === 0) return;
        setAnchor(rs[0]);
        animateTo(rs);
      });
    };
    const onStageAnimationEnd = (e: AnimationEvent) => {
      if (e.target instanceof Element && e.target.classList.contains('hsb-stage-slot')) {
        remeasure();
      }
    };
    const onSidebarTransitionEnd = (e: TransitionEvent) => {
      if (e.propertyName === 'width' && e.target instanceof Element && e.target.classList.contains('hsb-sidebar')) {
        remeasure();
      }
    };
    window.addEventListener('resize', remeasure);
    window.addEventListener('scroll', remeasure, true);
    document.addEventListener('fullscreenchange', remeasure);
    document.addEventListener('animationend', onStageAnimationEnd, true);
    document.addEventListener('transitionend', onSidebarTransitionEnd, true);
    // ResizeObserver晚于窗口resize回调，桌面／紧凑槽位的替换需要再量一次。
    const workspace = adaptDevice ? document.querySelector('[data-testid="dock-workspace"]') : null;
    const observer = workspace && typeof MutationObserver !== 'undefined' ? new MutationObserver(remeasure) : null;
    observer?.observe(workspace!, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(rafRef.current);
      observer?.disconnect();
      window.removeEventListener('resize', remeasure);
      window.removeEventListener('scroll', remeasure, true);
      document.removeEventListener('fullscreenchange', remeasure);
      document.removeEventListener('animationend', onStageAnimationEnd, true);
      document.removeEventListener('transitionend', onSidebarTransitionEnd, true);
    };
  }, [animateTo, adaptDevice, adaptiveTarget]);

  // ── 模态焦点与输入隔离：capture 阻止同 window 的编辑器快捷键 / 滚轮 ───────
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const card = cardRef.current;
    const focusCard = () => card?.focus({ preventScroll: true });
    focusCard();
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      if (e.key === 'Tab') {
        e.preventDefault();
        const buttons = Array.from(card?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        if (buttons.length === 0) { focusCard(); return; }
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = current < 0 ? (e.shiftKey ? buttons.length - 1 : 0)
          : (current + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next].focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!e.repeat) finishRef.current(false);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // 保留卡片按钮自身的 Enter / Space 默认激活，避免“跳过”变成下一步。
      if (e.key === 'Enter' && card?.contains(document.activeElement)
        && document.activeElement?.tagName === 'BUTTON') return;
      if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === 'ArrowLeft') {
        e.preventDefault();
        if (!e.repeat) goRef.current(e.key === 'ArrowLeft' ? -1 : 1);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => e.stopImmediatePropagation();
    const onWheel = (e: WheelEvent) => {
      e.stopImmediatePropagation();
      // 长说明在小屏卡片内部滚动，仍隔离编辑器快捷键／播放头滚轮。
      if (adaptDevice && card?.contains(e.target as Node) && (e.target as Element)?.closest?.('[data-tutorial-scroll]')) return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    document.addEventListener('fullscreenchange', focusCard);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('wheel', onWheel, true);
      document.removeEventListener('fullscreenchange', focusCard);
      if (previous instanceof HTMLElement && document.contains(previous)
        && card?.contains(document.activeElement)) previous.focus({ preventScroll: true });
    };
  }, [adaptDevice]);

  // 卡片内容 / 视口 / 字体改变后记录实际高度，用于四向放置判断。
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const measure = () => {
      const h = card.offsetHeight;
      if (h) setCardH(current => current === h ? current : h);
    };
    const raf = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => { cancelAnimationFrame(raf); observer.disconnect(); };
  }, []);

  if (!step) return null;

  const vw = viewport.width;
  const vh = viewport.height;
  const cardW = Math.min(340, vw - CARD_GAP * 2);
  const cardPos = anchor
    ? placeCard(anchor, cardW, cardH, vw, vh)
    : { top: Math.max(CARD_GAP, (vh - cardH) / 2), left: (vw - cardW) / 2 };

  // 整屏矩形 + 每洞一个子路径，evenodd 挖出洞
  const dimPath =
    `M0 0H${vw}V${vh}H0Z` +
    holes
      .map((h) => `M${h.left} ${h.top}H${h.left + h.width}V${h.top + h.height}H${h.left}Z`)
      .join('');

  const last = idx === steps.length - 1;
  const fadeCls = fadedIn && !closing ? 'opacity-100' : 'opacity-0';

  return (
    <div
      className={`fixed inset-0 z-9999 transition-opacity duration-300 ${fadeCls}`}
      role="dialog"
      aria-modal="true"
      aria-label="使用教程"
      data-tutorial-active="true"
      data-wheel-scroll=""
      onClick={(event) => {
        event.stopPropagation();
        // 按钮已执行自己的前进 / 后退 / 跳过，不能再冒泡触发一次前进。
        if ((event.target as Element).closest?.('button')) return;
        event.preventDefault();
        go(1);
      }}
    >
      {/* 遮罩 + 高亮洞边框：一张 SVG（洞数量随步骤变化，位置逐帧缓动） */}
      <svg className="pointer-events-none absolute inset-0" width={vw} height={vh} viewBox={`0 0 ${vw} ${vh}`} aria-hidden>
        <path d={dimPath} fill="rgba(0,0,0,0.72)" fillRule="evenodd" />
        {holes.map((h, i) => (
          <rect
            key={i}
            x={h.left}
            y={h.top}
            width={Math.max(0, h.width)}
            height={Math.max(0, h.height)}
            rx={8}
            fill="none"
            stroke="#FF66AB"
            strokeWidth={2}
            style={{
              filter: 'drop-shadow(0 0 9px rgba(255,102,171,0.55))',
              opacity: h.width > 6 && h.height > 6 ? 1 : 0,
              transition: 'opacity 200ms ease',
            }}
          />
        ))}
      </svg>

      {/* 说明卡片（四向定位，位置缓动，不遮挡目标） */}
      <div
        ref={cardRef}
        tabIndex={-1}
        className={adaptDevice ? "absolute flex flex-col overflow-hidden rounded-xl border border-[#28243c] bg-[#181628] p-4 shadow-[0_12px_40px_rgba(0,0,0,0.6)]" : "absolute rounded-xl border border-[#28243c] bg-[#181628] p-4 shadow-[0_12px_40px_rgba(0,0,0,0.6)]"}
        style={{ top: cardPos.top, left: cardPos.left, width: cardW, ...(adaptDevice ? { maxHeight: Math.max(0, vh - CARD_GAP * 2) } : {}), transition: TRANSITION }}
      >
        <div className={adaptDevice ? "flex shrink-0 items-start justify-between gap-3" : "flex items-start justify-between gap-3"}>
          <h3 className="text-[15px] font-semibold leading-6 text-white">{step.title}</h3>
          <button
            onClick={() => finish(false)}
            title="跳过教程（Esc）"
            className={adaptDevice ? "flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-[#28243c] hover:text-white" : "shrink-0 rounded-md p-1 text-zinc-500 transition-colors hover:bg-[#28243c] hover:text-white"}
          >
            <X size={14} />
          </button>
        </div>
        <p className={adaptDevice ? "mt-1.5 min-h-0 overflow-y-auto overscroll-contain text-[13px] leading-6 text-zinc-300" : "mt-1.5 text-[13px] leading-6 text-zinc-300"} data-tutorial-scroll={adaptDevice ? '' : undefined}>{step.desc}</p>
        {step.change && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs" data-testid="tutorial-change">
            <kbd className="rounded-md border border-[#2f2c49] bg-[#201e31] px-2 py-1 font-mono text-zinc-500 line-through decoration-zinc-500/70">{step.change.from}</kbd>
            <ChevronRight size={14} className="text-zinc-500" />
            <kbd className="rounded-md border border-[#FF66AB]/60 bg-[#FF66AB]/10 px-2 py-1 font-mono font-semibold text-[#FF66AB]">{step.change.to}</kbd>
          </div>
        )}
        <div className="mt-3 shrink-0 text-[11px] leading-4 text-zinc-400" data-testid="tutorial-click-hint">
          {last ? '点击任意位置完成' : '点击任意位置继续'}
        </div>
        <div className="mt-3 flex shrink-0 flex-col gap-3">
          <div className="flex items-center gap-3">
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1" aria-label={`第 ${idx + 1} 步，共 ${steps.length} 步`} data-testid="tutorial-progress">
              {steps.map((_, i) => (
                <span key={i} className={`h-1.5 shrink-0 rounded-full transition-[width,background-color] ${i === idx ? 'w-3.5 bg-[#FF66AB]' : 'w-1.5 bg-[#3b375b]'}`} />
              ))}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums leading-4 text-zinc-400" aria-hidden="true">{idx + 1} / {steps.length}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <button
              onClick={() => finish(false)}
              className={adaptDevice ? "min-h-11 shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs text-zinc-500 transition-colors hover:text-white" : "shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs text-zinc-500 transition-colors hover:text-white"}
            >
              跳过
            </button>
            <div className="flex shrink-0 items-center gap-2">
              <button
                onClick={() => go(-1)}
                disabled={idx === 0}
                className={adaptDevice ? "flex min-h-11 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md border border-[#28243c] px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:border-[#FF66AB]/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-40" : "flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md border border-[#28243c] px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:border-[#FF66AB]/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"}
              >
                <ChevronLeft size={12} />
                上一步
              </button>
              <button
                onClick={() => go(1)}
                className={adaptDevice ? "flex min-h-11 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md bg-[#FF66AB] px-3 py-1.5 text-xs font-semibold text-[var(--hsb-on-accent,#2a0f1f)] transition-colors hover:bg-[#ff7fb6]" : "flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md bg-[#FF66AB] px-3 py-1.5 text-xs font-semibold text-[var(--hsb-on-accent,#2a0f1f)] transition-colors hover:bg-[#ff7fb6]"}
              >
                {last ? '完成' : '下一步'}
                {!last && <ChevronRight size={12} />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
