// Current ppy default skin: OsuArgonSkinTransformer -> ArgonSliderBody, at
// osu 77df204 / framework f05a31a. This is the normal (.98), not Pro (.92),
// intrinsic material. The surrounding site's circle/arrow styles are separate.
import type { Vec2 } from '../objects/sliderPath';
import {
  rasterizeBodyProfile, type BodyRgb, type BodyRgba, type LegacyBodyDiagnostics,
  type LegacyBodyRasterOptions, type LegacyBodyRaster,
} from './legacySliderBody';

const f = Math.fround;
const OUTER_SIZE = f(128 - f(4 * f(128 * f(2 / 58))));
const BASE_PATH_RADIUS = f(OUTER_SIZE / 2);
export const DEFAULT_BODY_BORDER_PORTION = f(f(1.5625) * f(.128));
export const DEFAULT_BODY_ALPHA = f(.98);
const pack = (value: number) => Math.trunc(Math.max(0, Math.min(255, f(f(value * 255) + .5))));

/** Local Argon PathRadius. Screen sampling density does not enter this formula. */
export function defaultBodyRadius(judgementRadius: number): number {
  return f(BASE_PATH_RADIUS * f(f(judgementRadius) / f(64)));
}

/** Argon has a flat darkened core and combo rim, with AA and texture filtering.
 * It does not borrow Legacy's grey gradient, black shadow or .7 core opacity. */
export function defaultBodyLut(pathRadius: number, colour: BodyRgb, border: BodyRgba = [...colour, 1]): Uint8Array {
  const width = Math.trunc(Math.max(f(pathRadius), 1)) * 2;
  if (!Number.isFinite(width) || width < 2 || width > 16_384) throw new RangeError('Invalid default PathRadius');
  const output = new Uint8Array(width * 4);
  const darkFactor = f(1 / f(1 + f(4)));
  const body = colour.map(channel => Math.min(1, f(f(channel / 255) * darkFactor)));
  for (let i = 0; i < width; ++i) {
    const u = f(i / (width - 1)), rim = u <= DEFAULT_BODY_BORDER_PORTION;
    const offset = i * 4;
    for (let channel = 0; channel < 3; ++channel) output[offset + channel] = pack(rim ? f(border[channel] / 255) : body[channel]);
    const alpha = rim ? f(border[3]) : DEFAULT_BODY_ALPHA;
    output[offset + 3] = pack(f(alpha * Math.min(f(u / f(.02)), 1)));
  }
  return output;
}

export function rasterizeDefaultSliderBody(path: readonly Vec2[], judgementRadius: number, colour: BodyRgb,
  border: BodyRgba = [...colour, 1], diagnostics?: LegacyBodyDiagnostics, options?: LegacyBodyRasterOptions): LegacyBodyRaster | null {
  const radius = defaultBodyRadius(judgementRadius);
  return rasterizeBodyProfile(path, radius, () => defaultBodyLut(radius, colour, border), diagnostics, options);
}
