// 全局滚轮调时间（纯函数）：步长 = timingPointAt(当前时间).beatLength / divisor；
// 方向：上滚（deltaY<0）= 时间往前（更早），下滚 = 时间往后（更晚）；
// 触摸板小增量累计阈值；排除区判定（自身可滚动面板/输入控件放行原生滚动）。

import { describe, expect, it } from 'vitest';
import {
  WHEEL_EXCLUDE_SELECTOR,
  WheelStepAccumulator,
  seekWheelDelta,
  clampSeekTime,
  shouldHandleWheel,
  wheelSeekDeltaMs,
  wheelSnapSeekTime,
  wheelStepMs,
  routeWheel,
} from '@/editor/input/wheelSeek';

describe('wheelStepMs（单步 = 一拍按当前细分）', () => {
  it('beatLength/divisor', () => {
    expect(wheelStepMs(500, 4)).toBe(125);
    expect(wheelStepMs(500, 1)).toBe(500);
    expect(wheelStepMs(600, 3)).toBe(200);
  });

  it('非法 beatLength 回退 500ms 拍长', () => {
    expect(wheelStepMs(0, 4)).toBe(125);
    expect(wheelStepMs(-1, 4)).toBe(125);
    expect(wheelStepMs(Number.NaN, 4)).toBe(125);
  });

  it('非法 divisor 回退 4', () => {
    expect(wheelStepMs(500, 0)).toBe(125);
    expect(wheelStepMs(500, Number.NaN)).toBe(125);
  });
});

describe('wheelSeekDeltaMs（方向映射）', () => {
  it('上滚（负步数）= 时间往前（更早，负增量）', () => {
    expect(wheelSeekDeltaMs(-1, 500, 4)).toBe(-125);
  });

  it('下滚（正步数）= 时间往后（更晚，正增量）', () => {
    expect(wheelSeekDeltaMs(1, 500, 4)).toBe(125);
    expect(wheelSeekDeltaMs(2, 500, 4)).toBe(250);
  });

  it('零步 = 零增量', () => {
    expect(wheelSeekDeltaMs(0, 500, 4)).toBe(0);
  });

  it('Shift 倍率 ×4（2026-10-06 新增）；缺省/非法倍率回退 ×1', () => {
    expect(wheelSeekDeltaMs(1, 500, 4, 4)).toBe(500); // 125 × 4
    expect(wheelSeekDeltaMs(-1, 500, 4, 4)).toBe(-500);
    expect(wheelSeekDeltaMs(2, 500, 4, 4)).toBe(1000);
    expect(wheelSeekDeltaMs(1, 500, 4)).toBe(125); // 缺省 = ×1
    expect(wheelSeekDeltaMs(1, 500, 4, 1)).toBe(125);
    expect(wheelSeekDeltaMs(1, 500, 4, 0)).toBe(125); // 非法（≤0）回退 ×1
    expect(wheelSeekDeltaMs(1, 500, 4, Number.NaN)).toBe(125);
  });
});

describe('wheelSnapSeekTime（方向性网格吸附步进，2026-10-06：滚轮落点必须在线上）', () => {
  // ref=1000（网格原点）、step=125（1/4 线距）→ 线在 1000/1125/1250/1375/…
  const REF = 1000;
  const STEP = 125;

  it('在线上：往后 = 下一根线；往前 = 上一根线', () => {
    expect(wheelSnapSeekTime(1250, 1, STEP, REF)).toBe(1375); // 第 2 根 → 第 3 根
    expect(wheelSnapSeekTime(1250, -1, STEP, REF)).toBe(1125); // 第 2 根 → 第 1 根
  });

  it('不在线上：往后走到下一根线；往前每格退一整根线（退到上一根，不停在当前区间下沿——防播放中连滚困住）', () => {
    expect(wheelSnapSeekTime(1300, 1, STEP, REF)).toBe(1375); // 2.4 根处 → 第 3 根（进）
    expect(wheelSnapSeekTime(1300, -1, STEP, REF)).toBe(1125); // 2.4 根处 → 第 1 根（退一整根，非下沿 1250）
    expect(wheelSnapSeekTime(1200, 1, STEP, REF)).toBe(1250); // 1.6 根处 → 第 2 根
    expect(wheelSnapSeekTime(1200, -1, STEP, REF)).toBe(1000); // 1.6 根处 → 第 0 根（退一整根）
  });

  it('多步：一次滚多格走多根线', () => {
    expect(wheelSnapSeekTime(1300, 2, STEP, REF)).toBe(1500); // 2.4 → floor(2.4)+2 = 第 4 根
    expect(wheelSnapSeekTime(1300, -2, STEP, REF)).toBe(1000); // 2.4 → floor(2.4)−2 = 第 0 根
    expect(wheelSnapSeekTime(1250, 3, STEP, REF)).toBe(1625); // 在线上 2 → 2+3 = 第 5 根
    expect(wheelSnapSeekTime(1250, -3, STEP, REF)).toBe(875); // 在线上 2 → 2−3 = 第 −1 根
  });

  it('浮点贴线容差：pos 极接近整数视为在线上（不会因浮点误差少走一根）', () => {
    const almost = REF + 2 * STEP - 1e-9; // 理论第 2 根线的浮点下沿
    expect(wheelSnapSeekTime(almost, 1, STEP, REF)).toBe(REF + 3 * STEP);
    const almostUp = REF + 2 * STEP + 1e-9; // 第 2 根线的浮点上沿
    expect(wheelSnapSeekTime(almostUp, -1, STEP, REF)).toBe(REF + 1 * STEP);
  });

  it('非法步长回退线性步进；steps=0 原样', () => {
    expect(wheelSnapSeekTime(1300, 1, 0, REF)).toBe(1301);
    expect(wheelSnapSeekTime(1300, -2, Number.NaN, REF)).toBe(1298);
    expect(wheelSnapSeekTime(1300, 0, STEP, REF)).toBe(1300);
  });
});

describe('clampSeekTime（seek 范围钳制）', () => {
  it('下界 0', () => {
    expect(clampSeekTime(-5, 10_000)).toBe(0);
  });

  it('上界 = 内容末尾', () => {
    expect(clampSeekTime(99_999, 10_000)).toBe(10_000);
  });

  it('范围内原样', () => {
    expect(clampSeekTime(5000, 10_000)).toBe(5000);
  });

  it('内容末尾为 0 → 恒 0', () => {
    expect(clampSeekTime(5000, 0)).toBe(0);
  });
});

describe('WheelStepAccumulator（触摸板小增量累计阈值）', () => {
  it('单格滚轮（100px）= 1 步', () => {
    const acc = new WheelStepAccumulator(100);
    expect(acc.push(100)).toBe(1);
    expect(acc.push(-100)).toBe(-1);
  });

  it('小增量累计到阈值才产出（余数结转）', () => {
    const acc = new WheelStepAccumulator(100);
    expect(acc.push(40)).toBe(0);
    expect(acc.push(40)).toBe(0);
    expect(acc.push(40)).toBe(1); // 120 → 1 步余 20
    expect(acc.push(79)).toBe(0); // 99 不够
    expect(acc.push(1)).toBe(1); // 100 → 1 步
  });

  it('反向增量先抵消余数（触摸板往返不乱跳）', () => {
    const acc = new WheelStepAccumulator(100);
    expect(acc.push(60)).toBe(0);
    expect(acc.push(-60)).toBe(0);
    expect(acc.push(-100)).toBe(-1);
  });

  it('大增量一次多步', () => {
    const acc = new WheelStepAccumulator(100);
    expect(acc.push(350)).toBe(3);
    expect(acc.pending).toBe(50);
  });

  it('非法增量忽略', () => {
    const acc = new WheelStepAccumulator(100);
    expect(acc.push(Number.NaN)).toBe(0);
    expect(acc.pending).toBe(0);
  });

  it('reset 清空余数', () => {
    const acc = new WheelStepAccumulator(100);
    acc.push(60);
    acc.reset();
    expect(acc.pending).toBe(0);
    expect(acc.push(60)).toBe(0);
  });
});

describe('shouldHandleWheel（排除区判定：false = 放行原生滚动）', () => {
  /** 模拟 Element.closest：命中选择器返回非 null。 */
  const el = (hit: boolean) => ({ closest: () => (hit ? ({} as Element) : null) });

  it('普通元素（canvas/div）→ 处理（调时间）', () => {
    expect(shouldHandleWheel(el(false))).toBe(true);
  });

  it('目标在排除区内（closest 命中）→ 不处理', () => {
    expect(shouldHandleWheel(el(true))).toBe(false);
  });

  it('null/undefined 目标 → 处理', () => {
    expect(shouldHandleWheel(null)).toBe(true);
    expect(shouldHandleWheel(undefined)).toBe(true);
  });

  it('目标无 closest 方法（非 Element）→ 处理', () => {
    expect(shouldHandleWheel({} as unknown as Element)).toBe(true);
  });

  it('排除选择器覆盖 input/textarea/select/contenteditable/data-wheel-scroll', () => {
    expect(WHEEL_EXCLUDE_SELECTOR).toContain('input');
    expect(WHEEL_EXCLUDE_SELECTOR).toContain('textarea');
    expect(WHEEL_EXCLUDE_SELECTOR).toContain('select');
    expect(WHEEL_EXCLUDE_SELECTOR).toContain('contenteditable');
    expect(WHEEL_EXCLUDE_SELECTOR).toContain('[data-wheel-scroll]');
  });
});

describe('routeWheel（2026-10-08 用户定修饰键滚轮，对齐 lazer）', () => {
  const none = { ctrlKey: false, metaKey: false, altKey: false };
  it('Ctrl / Cmd + 滚轮 = 节奏细分（全编辑器，lazer EditorCycle*BeatSnapDivisor 全局键位）', () => {
    for (const area of ['timeline', 'central', 'other'] as const) {
      expect(routeWheel({ ...none, ctrlKey: true }, area)).toBe('divisor');
      expect(routeWheel({ ...none, metaKey: true }, area)).toBe('divisor');
      expect(routeWheel({ ...none, ctrlKey: true, altKey: true }, area)).toBe('divisor');
    }
  });

  it('Alt + 滚轮：上方时间轴 = 缩放（lazer ZoomableScrollContainer）；中间编辑区音效模式 = 音量、物件模式 = DS 倍率；其余区域不处理', () => {
    expect(routeWheel({ ...none, altKey: true }, 'timeline')).toBe('zoom');
    expect(routeWheel({ ...none, altKey: true }, 'central')).toBe('volume');
    expect(routeWheel({ ...none, altKey: true }, 'central', 'sound')).toBe('volume');
    expect(routeWheel({ ...none, altKey: true }, 'central', 'objects')).toBe('distance-spacing');
    expect(routeWheel({ ...none, altKey: true }, 'other')).toBe('none');
  });

  it('无修饰 = 调时间（原逻辑）', () => {
    for (const area of ['timeline', 'central', 'other'] as const) expect(routeWheel(none, area)).toBe('seek');
  });
});

describe('seekWheelDelta：Shift+滚轮被浏览器报成横向时仍能调时间（2026-10-11）', () => {
  it('Shift 且竖向为 0 → 用横向量', () => {
    expect(seekWheelDelta({ deltaX: 100, deltaY: 0, shiftKey: true })).toBe(100);
    expect(seekWheelDelta({ deltaX: -100, deltaY: 0, shiftKey: true })).toBe(-100);
  });
  it('Shift 但浏览器仍报竖向 → 用竖向量', () => {
    expect(seekWheelDelta({ deltaX: 0, deltaY: 100, shiftKey: true })).toBe(100);
  });
  it('不按 Shift：只看竖向（触控板横扫不调时间）', () => {
    expect(seekWheelDelta({ deltaX: 100, deltaY: 0, shiftKey: false })).toBe(0);
    expect(seekWheelDelta({ deltaX: 30, deltaY: -50, shiftKey: false })).toBe(-50);
  });
});
