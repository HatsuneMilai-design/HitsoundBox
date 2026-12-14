// DrawableOsuHitObject.applyDim: RGB 195 -> white during S-400 .. S-300.
// Interpolate and modulate in linear light; the object's alpha is independent.
const toLinear = (value: number) => value <= .04045 ? value / 12.92 : Math.pow((value + .055) / 1.055, 2.4);
const toSrgb = (value: number) => value <= .0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - .055;
const initial = toLinear(195 / 255);
export function repeatDimmingAt(time: number, sliderTime: number): number {
  return initial + (1 - initial) * Math.max(0, Math.min(1, (time - (sliderTime - 400)) / 100));
}
export interface RepeatTextureRegion { image: CanvasImageSource; x: number; y: number; width: number; height: number }
interface RegionCache { data: ImageData; frames: Map<number, HTMLCanvasElement> }
const decoded = new WeakMap<CanvasImageSource, Map<string, RegionCache>>();

/** Crop before decoding, so a huge skin arrow still only processes its 256px display window. */
export function repeatTextureRegion(image: CanvasImageSource, linearBrightness: number,
  region?: { x: number; y: number; width: number; height: number }): RepeatTextureRegion {
  const size = image as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
  const rect = region ?? { x: 0, y: 0, width: size.naturalWidth || size.width || 0, height: size.naturalHeight || size.height || 0 };
  const original = { image, ...rect };
  if (linearBrightness >= 1 || typeof document === 'undefined' || rect.width <= 0 || rect.height <= 0) return original;
  let regions = decoded.get(image);
  if (!regions) { regions = new Map(); decoded.set(image, regions); }
  const key = `${rect.x}/${rect.y}/${rect.width}/${rect.height}`;
  let cache = regions.get(key);
  if (!cache) {
    const crop = document.createElement('canvas');
    crop.width = Math.ceil(rect.width); crop.height = Math.ceil(rect.height);
    const ctx = crop.getContext('2d', { willReadFrequently: true });
    if (!ctx) return original;
    ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, crop.width, crop.height);
    cache = { data: ctx.getImageData(0, 0, crop.width, crop.height), frames: new Map() };
    regions.set(key, cache);
  }
  // 量化亮度键避免渐变窗口内逐帧缓存未命中反复创建离屏 canvas 与 ImageData。
  const quantized = Math.round(linearBrightness * 64) / 64;
  if (quantized >= 1) return original;
  let tinted = cache.frames.get(quantized);
  if (tinted) { cache.frames.delete(quantized); cache.frames.set(quantized, tinted); }
  else {
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < lut.length; i++) lut[i] = Math.round(toSrgb(toLinear(i / 255) * quantized) * 255);
    tinted = document.createElement('canvas'); tinted.width = cache.data.width; tinted.height = cache.data.height;
    const ctx = tinted.getContext('2d', { willReadFrequently: true }); if (!ctx) return original;
    const pixels = ctx.createImageData(tinted.width, tinted.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i] = lut[cache.data.data[i]]; pixels.data[i + 1] = lut[cache.data.data[i + 1]];
      pixels.data[i + 2] = lut[cache.data.data[i + 2]]; pixels.data[i + 3] = cache.data.data[i + 3];
    }
    ctx.putImageData(pixels, 0, 0); cache.frames.set(quantized, tinted);
    if (cache.frames.size > 32) {
      const oldestKey = cache.frames.keys().next().value!;
      const oldest = cache.frames.get(oldestKey);
      cache.frames.delete(oldestKey);
      if (oldest) { oldest.width = 0; oldest.height = 0; }
    }
  }
  return { image: tinted, x: 0, y: 0, width: tinted.width, height: tinted.height };
}
