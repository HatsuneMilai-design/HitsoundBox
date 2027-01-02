import { LATEST_LEGACY_SKIN_VERSION, type SkinConfig } from './types';
import { SKIN_VISUAL_SCALE, type Rgb } from '../playfield/objectSkin';
import { repeatTextureRegion } from '../playfield/repeatDimming';

let nextRevision = 1;
const MAX_TINT_PIXELS = 8_000_000;

/** A static osu! standard skin. Image keys are lowercase, without extension or @2x. */
export class CustomSkinRenderer {
  readonly revision = nextRevision++;
  readonly config: SkinConfig;
  private readonly images: Record<string, HTMLImageElement>;
  private readonly densities: Record<string, number>;
  private readonly ballFrames: readonly string[];
  private readonly tinted = new Map<string, HTMLCanvasElement>();
  private readonly tintSizes = new WeakMap<HTMLCanvasElement, number>();
  private readonly lostCanvases = new WeakSet<HTMLCanvasElement>();
  private tintPixels = 0;
  private sliderSpecNeedsConversion: boolean | null = null;

  constructor(images: Record<string, HTMLImageElement>, config: SkinConfig, densities: Record<string, number> = {}) {
    this.images = images;
    this.config = { ...config, legacyVersion: config.legacyVersion ?? LATEST_LEGACY_SKIN_VERSION };
    this.densities = densities;
    const frames: string[] = [];
    for (let i = 0; this.images[`sliderb${i}`]; i++) frames.push(`sliderb${i}`);
    this.ballFrames = frames.length ? frames : this.images['sliderb-0'] ? ['sliderb-0'] : this.images.sliderb ? ['sliderb'] : [];
  }

  prewarm(): void {
    const spec = this.images['sliderb-spec'];
    if (spec && typeof document !== 'undefined') this.prepareAdditiveSpec(spec);
  }

  has(key: string): boolean { return !!this.images[key.toLowerCase()]; }

  sliderBallFrames(): readonly string[] { return this.ballFrames; }

  private size(key: string): { image: HTMLImageElement; width: number; height: number } | null {
    const image = this.images[key];
    if (!image) return null;
    const density = this.densities[key] === 2 ? 2 : 1;
    return { image, width: (image.naturalWidth || image.width) / density, height: (image.naturalHeight || image.height) / density };
  }

  private evictTint(cacheKey: string, canvas: HTMLCanvasElement): void {
    if (this.tinted.get(cacheKey) !== canvas) return;
    this.tinted.delete(cacheKey);
    this.tintPixels = Math.max(0, this.tintPixels - (this.tintSizes.get(canvas) ?? 0));
  }

  private cachedTint(cacheKey: string): HTMLCanvasElement | undefined {
    const cached = this.tinted.get(cacheKey);
    if (!cached) return;
    if (!cached.width || !cached.height || this.lostCanvases.has(cached) ||
        (typeof cached.addEventListener !== 'function' && cached.getContext('2d')?.isContextLost?.())) {
      this.evictTint(cacheKey, cached);
      return;
    }
    this.tinted.delete(cacheKey);
    this.tinted.set(cacheKey, cached);
    return cached;
  }

  private storeTinted(cacheKey: string, canvas: HTMLCanvasElement, pixels: number): void {
    for (const [oldKey, old] of this.tinted) {
      if (this.tintPixels + pixels <= MAX_TINT_PIXELS) break;
      this.evictTint(oldKey, old);
      old.width = 0;
      old.height = 0;
    }
    this.tinted.set(cacheKey, canvas);
    this.tintSizes.set(canvas, pixels);
    this.tintPixels += pixels;
    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('contextlost', () => {
        this.lostCanvases.add(canvas);
        this.evictTint(cacheKey, canvas);
      }, { once: true });
    }
  }

  private prepareAdditiveSpec(image: HTMLImageElement): CanvasImageSource {
    if (this.sliderSpecNeedsConversion === false) return image;
    const cacheKey = 'sliderb-spec:additive';
    const cached = this.cachedTint(cacheKey);
    if (cached) return cached;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) return image;
    const canvas = document.createElement('canvas');
    const reduction = Math.min(1, Math.sqrt(MAX_TINT_PIXELS / (width * height)));
    canvas.width = Math.max(1, Math.floor(width * reduction));
    canvas.height = Math.max(1, Math.floor(height * reduction));
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) ?? canvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
      this.sliderSpecNeedsConversion = false;
      canvas.width = 0;
      canvas.height = 0;
      return image;
    }
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    let imageData: ImageData;
    try {
      imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
      this.sliderSpecNeedsConversion = false;
      canvas.width = 0;
      canvas.height = 0;
      return image;
    }
    const data = imageData.data;
    let hasOpaqueBlack = false;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 0 && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) {
        hasOpaqueBlack = true;
        break;
      }
    }
    if (!hasOpaqueBlack) {
      this.sliderSpecNeedsConversion = false;
      canvas.width = 0;
      canvas.height = 0;
      return image;
    }
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      const pr = (data[i] * a) / 255;
      const pg = (data[i + 1] * a) / 255;
      const pb = (data[i + 2] * a) / 255;
      const max = Math.max(pr, pg, pb);
      if (max <= 0) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
      } else {
        data[i] = Math.min(255, Math.round((pr * 255) / max));
        data[i + 1] = Math.min(255, Math.round((pg * 255) / max));
        data[i + 2] = Math.min(255, Math.round((pb * 255) / max));
        data[i + 3] = Math.min(255, Math.round(max));
      }
    }
    ctx.putImageData(imageData, 0, 0);
    this.sliderSpecNeedsConversion = true;
    this.storeTinted(cacheKey, canvas, canvas.width * canvas.height);
    return canvas;
  }

  private source(key: string, colour?: Rgb): CanvasImageSource {
    const image = this.images[key];
    if (key === 'sliderb-spec' && !colour && typeof document !== 'undefined') return this.prepareAdditiveSpec(image);
    if (!colour || colour.every(channel => channel === 255) || typeof document === 'undefined') return image;
    const cacheKey = `${key}:${colour.join(',')}`;
    const cached = this.cachedTint(cacheKey);
    if (cached) return cached;
    const canvas = document.createElement('canvas');
    const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
    // Extremely large accepted textures still receive their combo tint, using a bounded bitmap.
    const reduction = Math.min(1, Math.sqrt(MAX_TINT_PIXELS / (width * height)));
    canvas.width = Math.max(1, Math.floor(width * reduction));
    canvas.height = Math.max(1, Math.floor(height * reduction));
    const pixels = canvas.width * canvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return image;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    // Multiply RGB, then restore the original alpha. Transparent skin artwork stays transparent.
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = `rgb(${colour.join(',')})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    this.storeTinted(cacheKey, canvas, pixels);
    return canvas;
  }

  dispose(): void {
    for (const canvas of this.tinted.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.tinted.clear();
    this.tintPixels = 0;
    this.sliderSpecNeedsConversion = null;
  }

  /** Radius is the site's visual radius; undo its default artwork padding for imported textures. */
  draw(ctx: CanvasRenderingContext2D, key: string, x: number, y: number, radius: number, colour?: Rgb, scale = 1, linearBrightness = 1): boolean {
    key = key.toLowerCase();
    const asset = this.size(key);
    if (!asset) return false;
    const unit = radius / SKIN_VISUAL_SCALE / 64 * scale;
    const source = this.source(key, colour);
    if (key === 'reversearrow' && (asset.width > 256 || asset.height > 256)) {
      // LegacySkinExtensions.WithMaximumSize crops in the texture's display
      // coordinates, then preserves ScaleAdjust (@2x). It does not fit/resize.
      const width = Math.min(asset.width, 256), height = Math.min(asset.height, 256);
      // A tinted bitmap may have been reduced to keep its pixel cache bounded.
      const sourceWidth = source === asset.image ? asset.image.naturalWidth || asset.image.width : (source as HTMLCanvasElement).width;
      const sourceHeight = source === asset.image ? asset.image.naturalHeight || asset.image.height : (source as HTMLCanvasElement).height;
      const sx = sourceWidth / asset.width, sy = sourceHeight / asset.height;
      const region = { x: (asset.width - width) * sx / 2, y: (asset.height - height) * sy / 2, width: width * sx, height: height * sy };
      const texture = linearBrightness < 1 ? repeatTextureRegion(source, linearBrightness, region) : { image: source, ...region };
      ctx.drawImage(texture.image, texture.x, texture.y, texture.width, texture.height,
        x - width * unit / 2, y - height * unit / 2, width * unit, height * unit);
      return true;
    }
    const width = asset.width * unit, height = asset.height * unit;
    if (key === 'reversearrow' && linearBrightness < 1) {
      const texture = repeatTextureRegion(source, linearBrightness);
      ctx.drawImage(texture.image, texture.x, texture.y, texture.width, texture.height, x - width / 2, y - height / 2, width, height);
      return true;
    }
    ctx.drawImage(source, x - width / 2, y - height / 2, width, height);
    return true;
  }

  /** Missing any digit falls back for the complete number, rather than silently dropping digits. */
  drawNumber(ctx: CanvasRenderingContext2D, value: number, x: number, y: number, radius: number): boolean {
    const prefix = this.config.hitCirclePrefix.toLowerCase();
    const digits = [...String(value)].map(digit => this.size(`${prefix}-${digit}`));
    if (digits.some(digit => !digit)) return false;
    const scale = radius / SKIN_VISUAL_SCALE / 64 * 0.8;
    const overlap = this.config.hitCircleOverlap;
    const width = digits.reduce((sum, digit) => sum + digit!.width, 0) - overlap * Math.max(0, digits.length - 1);
    let left = x - width * scale / 2;
    for (const digit of digits) {
      ctx.drawImage(digit!.image, left, y - digit!.height * scale / 2, digit!.width * scale, digit!.height * scale);
      left += (digit!.width - overlap) * scale;
    }
    return true;
  }
}
