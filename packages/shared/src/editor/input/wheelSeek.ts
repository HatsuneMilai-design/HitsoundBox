// 全局滚轮调时间（纯函数；布局整改 §4 硬需求）。
// 方向：上滚（deltaY<0）= 时间往前（更早），下滚 = 时间往后（更晚）——
// 编辑器全域同一方向（详细时间轴/Playfield/顶栏空白一致，不两套方向打架）。
// 步长 = timingPointAt(currentTime).beatLength / beatDivisor（一拍按当前细分），
// 按住 Shift = 4 倍步进（wheelSeekDeltaMs multiplier）；
// 触摸板小增量经 WheelStepAccumulator 累计到阈值才产出整步；
// 排除区：目标在 input/textarea/select/contenteditable/[data-wheel-scroll] 内 → 放行原生滚动。

/** 单步时长（ms）：一拍按当前细分。非法 beatLength 回退 500（120 BPM），非法 divisor 回退 4。 */
export function wheelStepMs(beatLengthMs: number, divisor: number): number {
  const beat = Number.isFinite(beatLengthMs) && beatLengthMs > 0 ? beatLengthMs : 500;
  const div = Number.isFinite(divisor) && divisor >= 1 ? Math.round(divisor) : 4;
  return beat / div;
}

/** 一次滚轮操作的时间增量（ms）= 整步数（带符号）× 单步 × 倍率（Shift = 4 倍，缺省 1）。负 = 往前，正 = 往后。 */
export function wheelSeekDeltaMs(steps: number, beatLengthMs: number, divisor: number, multiplier = 1): number {
  const mul = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
  return steps * wheelStepMs(beatLengthMs, divisor) * mul;
}

/**
 * 方向性网格吸附步进（2026-10-06，用户定：滚轮落点必须在线上）：
 * 从 cur 出发沿滚轮方向走 |steps| 根线——
 * - 往后（steps>0）：当前位置所在线的下一根起第 steps 根（已在线上则再往后 steps 根）；
 * - 往前（steps<0）：**每格退一整根线**——离线时退到「上一根线」
 *   （不是当前区间下沿！否则播放推进会让连滚永远困在同一根线附近 = 用户感知的「被阻止」）；
 * - 非法步长（≤0/NaN）回退线性 cur+steps；steps=0 原样。
 * ref = 网格原点（当前红线 time）；step = 线距（beatLength/divisor，可含 Shift 倍率）。
 */
export function wheelSnapSeekTime(cur: number, steps: number, stepMs: number, refMs: number): number {
  if (steps === 0) return cur;
  if (!Number.isFinite(stepMs) || stepMs <= 0) return cur + steps;
  const pos = (cur - refMs) / stepMs;
  const EPS = 1e-4; // 浮点贴线容差（pos 极接近整数即视为在线上）
  const n = Math.abs(steps);
  if (steps > 0) return refMs + (Math.floor(pos + EPS) + n) * stepMs;
  return refMs + (Math.floor(pos + EPS) - n) * stepMs;
}

/** seek 目标钳制到 [0, contentEnd]（contentEnd ≤ 0 时恒 0 = 无可 seek 内容）。 */
export function clampSeekTime(time: number, contentEndMs: number): number {
  const end = Number.isFinite(contentEndMs) ? Math.max(0, contentEndMs) : 0;
  if (!Number.isFinite(time)) return 0;
  return Math.min(end, Math.max(0, time));
}

/** 默认累计阈值（像素）：一格鼠标滚轮（Chrome/Windows deltaY=100）= 1 步。 */
export const WHEEL_STEP_THRESHOLD_PX = 100;

/**
 * 触摸板/高精度滚轮小增量累计器：累计满阈值才产出整步（带符号），余数结转。
 * 反向增量先抵消余数（触摸板快速往返不乱跳步）。
 */
export class WheelStepAccumulator {
  private acc = 0;
  private readonly threshold: number;

  constructor(threshold: number = WHEEL_STEP_THRESHOLD_PX) {
    this.threshold = threshold;
  }

  /** 喂入像素增量（已按 deltaMode 归一），返回本次产出的整步数（0 = 未满阈值）。 */
  push(deltaPx: number): number {
    if (!Number.isFinite(deltaPx) || this.threshold <= 0) return 0;
    this.acc += deltaPx;
    const steps = Math.trunc(this.acc / this.threshold);
    if (steps !== 0) this.acc -= steps * this.threshold;
    return steps;
  }

  /** 当前未满阈值的余数（带符号像素）。 */
  get pending(): number {
    return this.acc;
  }

  reset(): void {
    this.acc = 0;
  }
}

/** 排除区选择器：输入控件 + 显式标记的可滚动面板（音效库列表/Hitsound 面板/快捷键面板/弹窗滚动区）。 */
export const WHEEL_EXCLUDE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [data-wheel-scroll]';

/**
 * 排除区判定：true = 编辑器接管滚轮调时间；false = 放行原生滚动。
 * 事件目标（或其祖先）命中 WHEEL_EXCLUDE_SELECTOR → 放行。
 */
export function shouldHandleWheel(target: unknown): boolean {
  if (target === null || target === undefined) return true;
  const el = target as { closest?: (selector: string) => unknown };
  if (typeof el.closest !== 'function') return true;
  return !el.closest(WHEEL_EXCLUDE_SELECTOR);
}

/** 滚轮动作（routeWheel 结果）。 */
export type WheelAction = 'divisor' | 'zoom' | 'volume' | 'distance-spacing' | 'none' | 'seek';

/**
 * 编辑器滚轮修饰键路由（2026-10-08 用户定，对齐 ppy lazer）：
 * - Ctrl / Cmd + 滚轮 = 节奏细分（全编辑器；lazer EditorCycleNext/PreviousBeatSnapDivisor 全局键位，
 *   同时拦截浏览器自带的 Ctrl+滚轮页面缩放）；
 * - Alt + 滚轮：上方时间轴 = 缩放（lazer ZoomableScrollContainer：holding alt → zoom）；
 *   中间编辑区：音效模式 = 音量条，物件模式 = 调整固定间距（DS）倍率（不触发音量）；其余区域不处理；
 * - 无修饰 = 调时间（Shift = 4 倍步进，在调时间逻辑内处理）。
 */
export function routeWheel(
  mods: { ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  area: 'timeline' | 'central' | 'other',
  editMode: 'sound' | 'objects' = 'sound',
): WheelAction {
  if (mods.ctrlKey || mods.metaKey) return 'divisor';
  if (mods.altKey) {
    if (area === 'timeline') return 'zoom';
    if (area === 'central') return editMode === 'objects' ? 'distance-spacing' : 'volume';
    return 'none';
  }
  return 'seek';
}

/**
 * 调时间用的滚动量（2026-10-11 交互审查）：按住 Shift 时 Chromium / Firefox（Windows、Linux）把竖向滚轮报成横向
 * （deltaX 有值、deltaY = 0），macOS 在系统层也这样转——原先只读 deltaY，Shift+滚轮（4 倍步进）完全不动。
 * 竖向量为 0 且按着 Shift 时改读横向量；其余情况仍只看竖向（触控板横扫不调时间）。
 */
export function seekWheelDelta(e: { deltaX: number; deltaY: number; shiftKey: boolean }): number {
  if (e.shiftKey && e.deltaY === 0) return e.deltaX;
  return e.deltaY;
}
