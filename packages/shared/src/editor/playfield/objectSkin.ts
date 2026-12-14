// 扁平物件皮肤（2026-10-08 美术改版，用户倾向扁平化、由我定稿）：
// 「深色核心 + combo 色环 + 白数字」——任何背景图上都清楚（亮图靠深核心、暗图靠鲜艳色环），
// 与站点深色界面 / 粉色强调一致。只管颜色与线宽；时间、缩放、层级等机制仍按 ppy（objectRenderer）。
// - 圆圈（物件 / 滑条头 / 折返 / 尾）：核心 = 深底混入少量 combo 色；外缘 combo 色环；数字白。
// - editor 模式过点（白化）：核心浅色、环白、数字深——「已经过」一眼可辨。
// - 滑条身：同款深核心 + combo 色边（与头圈连成一体）；选中时边直接变蓝 / 红。
// - approach circle：combo 色（lazer 默认皮肤同为 combo 色）。

export type Rgb = [number, number, number];

/**
 * 物件外观半径 / 判定半径（2026-10-09 用户对比 osu!stable「间距不对」后定）：stable 默认皮肤的打击圆贴图四周有透明留白，
 * 看得见的圆约为判定半径的 92%（截图实测约 93%）。原先按判定半径画，几乎相切的圆就贴在一起。
 * 只缩外观（圆、滑条头尾圈、身子、球、跟随圈、缩圈、刻度、选中圈整体等比）；点选 / 放置 / 堆叠等判定仍按判定半径。
 */
export const SKIN_VISUAL_SCALE = 0.92;

/** 判定半径 → 外观半径（游玩区渲染用）。 */
export function visualCircleRadius(hitRadius: number): number {
  return hitRadius * SKIN_VISUAL_SCALE;
}

/** 核心深底色。 */
export const SKIN_CORE_BASE: Rgb = [18, 18, 26];
/** 核心混入 combo 色的比例。 */
export const SKIN_CORE_TINT = 0.08;
/** combo 色环线宽（× 圆圈半径）。 */
export const SKIN_RING_WIDTH = 0.15;
/** approach circle 线宽（× 圆圈半径；颜色 = combo 色）。 */
export const SKIN_APPROACH_WIDTH = 0.07;
/** 数字色（未过点）。 */
export const SKIN_NUMBER = '#ffffff';
/** editor 过点：核心 / 环 / 数字。 */
export const SKIN_PASSED_CORE: Rgb = [232, 232, 238];
export const SKIN_PASSED_RING: Rgb = [255, 255, 255];
export const SKIN_PASSED_NUMBER = '#16161e';

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

export function rgbCss(c: Rgb, alpha = 1): string {
  return alpha >= 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

/** 圆圈三色（核心 / 环 / 数字）；passed = editor 过点白化。 */
export function circleSkin(combo: Rgb, passed: boolean): { core: Rgb; ring: Rgb; number: string } {
  if (passed) return { core: SKIN_PASSED_CORE, ring: SKIN_PASSED_RING, number: SKIN_PASSED_NUMBER };
  return { core: mixRgb(SKIN_CORE_BASE, combo, SKIN_CORE_TINT), ring: combo, number: SKIN_NUMBER };
}
