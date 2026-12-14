/** 教程高亮目标的滚动判定（纯逻辑，测试无需 DOM）。 */
export interface TutorialRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** 目标是否有一部分超出视口。注意不能用给高亮洞用的「裁到视口内」矩形判断。 */
export function tutorialNeedsScroll(rect: TutorialRect, viewportWidth: number, viewportHeight: number): boolean {
  return rect.top < 0 || rect.left < 0
    || rect.top + rect.height > viewportHeight
    || rect.left + rect.width > viewportWidth;
}

/** 比视口八成还高的目标对齐顶部；普通目标只做最小滚动。 */
export function tutorialScrollBlock(rect: TutorialRect, viewportHeight: number): ScrollLogicalPosition {
  return rect.height > viewportHeight * 0.8 ? 'start' : 'nearest';
}
