import { defaultBodyRadius } from './defaultSliderBody';
import { SKIN_VISUAL_SCALE } from './objectSkin';

/** The user's reference keeps circles slightly wider than the slider body. */
export const CIRCLE_BODY_RATIO = 1.02;

/** Keep the site's flat circle appearance, with its outer edge just outside the
 * current default slider body. Imported skin artwork keeps its
 * original sizing. This does not change the shared ball/tick/arrow/body radius. */
export function renderedCircleRadius(visualRadius: number, hasCustomSkin = false): number {
  return hasCustomSkin ? visualRadius : defaultBodyRadius(visualRadius / SKIN_VISUAL_SCALE) * CIRCLE_BODY_RATIO;
}
