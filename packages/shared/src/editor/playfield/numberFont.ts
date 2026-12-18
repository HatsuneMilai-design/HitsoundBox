// Combo 位图数字字体（基于 SIL OFL 1.1 开源字体 Nunito Bold 超采样渲染）：
// 由 scripts/generate-combo-numerals.mjs（调用 generate-combo-numerals.py）确定性生成
// ComboNumerals-Bold.bin（BMFont v3）+ ComboNumerals-Bold_0.png（0-9 字形图集）。
// 解析（parseBmFontBin）与布局（layoutDigits）为纯函数可单测；BitmapNumberFont 负责
// 浏览器端加载/按色染色/sprite 绘制；未加载完成时调用方回退 fillText（Trebuchet）。

/** BMFont 字符记录。 */
export interface BmGlyph {
  x: number;
  y: number;
  w: number;
  h: number;
  xoffset: number;
  yoffset: number;
  xadvance: number;
  page: number;
}

export interface BmFontMetrics {
  fontSize: number;
  lineHeight: number;
  base: number;
  scaleW: number;
  scaleH: number;
  pages: string[];
  chars: Map<number, BmGlyph>;
  /** kerning 对：key = first * 2^32 + second（char code 对），value = 推进修正量。 */
  kernings: Map<number, number>;
}

/** 解析 BMFont 二进制（.bin，BMF v3：info/common/pages/chars/kerning 块）。 */
export function parseBmFontBin(bytes: Uint8Array): BmFontMetrics {
  if (bytes.length < 4 || bytes[0] !== 0x42 || bytes[1] !== 0x4d || bytes[2] !== 0x46 || bytes[3] !== 3) {
    throw new Error('not a BMFont v3 binary');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fontSize = 0;
  let lineHeight = 0;
  let base = 0;
  let scaleW = 0;
  let scaleH = 0;
  const pages: string[] = [];
  const chars = new Map<number, BmGlyph>();
  const kernings = new Map<number, number>();

  let off = 4;
  while (off + 5 <= bytes.length) {
    const type = bytes[off];
    const size = view.getUint32(off + 1, true);
    off += 5;
    if (off + size > bytes.length) throw new Error('truncated BMFont block');
    switch (type) {
      case 1: // info
        fontSize = view.getInt16(off, true);
        break;
      case 2: // common
        lineHeight = view.getUint16(off, true);
        base = view.getUint16(off + 2, true);
        scaleW = view.getUint16(off + 4, true);
        scaleH = view.getUint16(off + 6, true);
        break;
      case 3: {
        // pages：零结尾字符串列表
        let p = off;
        const end = off + size;
        while (p < end) {
          let z = p;
          while (z < end && bytes[z] !== 0) z++;
          pages.push(new TextDecoder('latin1').decode(bytes.subarray(p, z)));
          p = z + 1;
        }
        break;
      }
      case 4: {
        // chars：每条 20B
        for (let p = off; p + 20 <= off + size; p += 20) {
          const id = view.getUint32(p, true);
          chars.set(id, {
            x: view.getUint16(p + 4, true),
            y: view.getUint16(p + 6, true),
            w: view.getUint16(p + 8, true),
            h: view.getUint16(p + 10, true),
            xoffset: view.getInt16(p + 12, true),
            yoffset: view.getInt16(p + 14, true),
            xadvance: view.getInt16(p + 16, true),
            page: bytes[p + 18],
          });
        }
        break;
      }
      case 5: {
        // kerning pairs：每条 10B
        for (let p = off; p + 10 <= off + size; p += 10) {
          const first = view.getUint32(p, true);
          const second = view.getUint32(p + 4, true);
          kernings.set(first * 2 ** 32 + second, view.getInt16(p + 8, true));
        }
        break;
      }
    }
    off += size;
  }
  return { fontSize, lineHeight, base, scaleW, scaleH, pages, chars, kernings };
}

// ---------------------------------------------------------------------------
// 布局（baseline 相对坐标：dy = yoffset − base，glyph 顶相对基线为负值）
// ---------------------------------------------------------------------------

export interface DigitPlacement {
  g: BmGlyph;
  /** 相对整串起点的 x（已含 xoffset 与 kerning）。 */
  dx: number;
  /** 相对 baseline 的 glyph 顶 y（= yoffset − base）。 */
  dy: number;
}

export interface DigitsLayout {
  placements: DigitPlacement[];
  /** 整串 advance 总宽（不含末字符 xoffset 盈余；居中用）。 */
  width: number;
  /** 包围盒（baseline 相对）：top = min(dy)，bottom = max(dy + h)。 */
  top: number;
  bottom: number;
}

/** 数字串布局（value 为 combo 数字；缺失字符跳过并按半个 fontSize 推进）。 */
export function layoutDigits(m: BmFontMetrics, value: number): DigitsLayout | null {
  const s = String(value);
  const placements: DigitPlacement[] = [];
  let pen = 0;
  let prev = -1;
  let top = Infinity;
  let bottom = -Infinity;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    const g = m.chars.get(code);
    if (!g) {
      pen += m.fontSize * 0.5;
      prev = code;
      continue;
    }
    if (prev >= 0) pen += m.kernings.get(prev * 2 ** 32 + code) ?? 0;
    placements.push({ g, dx: pen + g.xoffset, dy: g.yoffset - m.base });
    pen += g.xadvance;
    top = Math.min(top, g.yoffset - m.base);
    bottom = Math.max(bottom, g.yoffset - m.base + g.h);
    prev = code;
  }
  if (placements.length === 0) return null;
  return { placements, width: pen, top, bottom };
}

// ---------------------------------------------------------------------------
// 浏览器端字体：加载（.bin + .png）→ 按色染色缓存 → sprite 绘制
// ---------------------------------------------------------------------------

/** 染色工厂（可注入测试）：返回把字形图集整体染为 colour 的图源。 */
export type TintFn = (image: CanvasImageSource, colour: string) => CanvasImageSource;

function imageSize(image: CanvasImageSource): { w: number; h: number } {
  const img = image as HTMLImageElement;
  const w = img.naturalWidth ?? img.width;
  const h = img.naturalHeight ?? img.height;
  return { w, h };
}

function isPureWhiteColour(colour: string): boolean {
  const value = colour.trim().toLowerCase();
  return value === '#ffffff' || value === '#fff' || value === 'white'
    || /^rgba?\(\s*255\s*,\s*255\s*,\s*255(?:\s*,\s*1(?:\.0+)?)?\s*\)$/.test(value);
}

function isCanvas(t: CanvasImageSource): t is HTMLCanvasElement | OffscreenCanvas {
  return 'getContext' in t && typeof t.getContext === 'function';
}

const defaultTint: TintFn = (image, colour) => {
  // 图集本身是白色，直接绘制原图可避免 WebView2 丢失离屏纹理后数字消失。
  if (isPureWhiteColour(colour)) return image;
  const { w, h } = imageSize(image);
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const ctx = c.getContext('2d', { willReadFrequently: true }) ?? c.getContext('2d');
  if (!ctx) return image;
  ctx.drawImage(image, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
};

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = async () => {
      try {
        await img.decode?.();
      } catch {
        // onload 已成功，解码异常时仍可使用原图。
      } finally {
        resolve(img);
      }
    };
    img.onerror = () => reject(new Error(`image load failed: ${url}`));
    img.src = url;
  });
}

/** 数字 em 高度 / 物件半径（2026-10-07 用户定：原 1.1 太大，数字笔画高 ≈ 0.5R ≈ 物件直径 1/4）。 */
export const NUMBER_FONT_SCALE = 0.7;

export class BitmapNumberFont {
  private readonly tinted = new Map<string, CanvasImageSource>();
  private readonly metrics: BmFontMetrics;
  private readonly image: CanvasImageSource;
  private readonly tint: TintFn;

  constructor(metrics: BmFontMetrics, image: CanvasImageSource, tint: TintFn = defaultTint) {
    this.metrics = metrics;
    this.image = image;
    this.tint = tint;
  }

  /** 加载位图字体（.bin 描述 + .png 图集）；非浏览器环境/加载失败 → null（调用方回退 fillText）。 */
  static async load(binUrl: string, imageUrl: string): Promise<BitmapNumberFont | null> {
    if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof fetch === 'undefined') return null;
    try {
      const [buf, img] = await Promise.all([
        fetch(binUrl).then((r) => {
          if (!r.ok) throw new Error(`font bin ${r.status}`);
          return r.arrayBuffer();
        }),
        loadImage(imageUrl),
      ]);
      return new BitmapNumberFont(parseBmFontBin(new Uint8Array(buf)), img);
    } catch {
      return null;
    }
  }

  private tintedOf(colour: string): CanvasImageSource {
    const cached = this.tinted.get(colour);
    if (cached) {
      if (!isCanvas(cached)) return cached;
      const ctx2d = cached.getContext('2d') as { isContextLost?: () => boolean } | null;
      const lost = cached.width === 0 || cached.height === 0 || ctx2d?.isContextLost?.() === true;
      if (!lost) return cached;
      this.tinted.delete(colour);
    }

    const t = this.tint(this.image, colour);
    this.tinted.set(colour, t);
    if (isCanvas(t) && typeof t.addEventListener === 'function') {
      t.addEventListener('contextlost', () => {
        if (this.tinted.get(colour) === t) this.tinted.delete(colour);
      }, { once: true });
    }
    return t;
  }

  /**
   * 在 (cx, cy) 居中绘制数字串。pxHeight = 目标 em 高度（px；= 原 fillText 的字号，
   * scale = pxHeight / fontSize）。alpha 由调用方经 ctx.globalAlpha 控制。
   */
  drawNumber(ctx: CanvasRenderingContext2D, value: number, cx: number, cy: number, pxHeight: number, colour: string): void {
    const layout = layoutDigits(this.metrics, value);
    if (!layout) return;
    const scale = pxHeight / this.metrics.fontSize;
    const src = this.tintedOf(colour);
    const x0 = cx - (layout.width * scale) / 2;
    const baselineY = cy - ((layout.top + layout.bottom) / 2) * scale;
    for (const p of layout.placements) {
      ctx.drawImage(
        src,
        p.g.x,
        p.g.y,
        p.g.w,
        p.g.h,
        x0 + p.dx * scale,
        baselineY + p.dy * scale,
        p.g.w * scale,
        p.g.h * scale,
      );
    }
  }
}

/** 站点内 combo 数字位图资源（public/fonts/combo/）。 */
export const COMBO_FONT_BIN_URL = '/fonts/combo/ComboNumerals-Bold.bin';
export const COMBO_FONT_IMAGE_URL = '/fonts/combo/ComboNumerals-Bold_0.png';

/** 加载站点 combo 数字字体（失败/非浏览器 → null）。 */
export function loadComboNumberFont(): Promise<BitmapNumberFont | null> {
  return BitmapNumberFont.load(COMBO_FONT_BIN_URL, COMBO_FONT_IMAGE_URL);
}
