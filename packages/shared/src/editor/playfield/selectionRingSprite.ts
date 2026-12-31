// 选中环精灵（2026-10-11 全选卡顿，参考 lazer）：lazer 编辑器全选时同样让所有选中物件保持存活、每帧画出全部
// 选区框（EditorBlueprintContainer: KeepAllAlive；OsuSelectionBlueprint.AlwaysShowWhenSelected = true），
// 不卡是因为每个框都是 GPU 合批的固定尺寸四边形（HitCirclePiece = RingPiece + Scale）。
// Canvas 2D 的对应做法：同一尺寸的虚线环只矢量描边一次到离屏画布，之后每个节点 drawImage 盖章。
// 实测 MIMI 全选 645 物件 / 889 环：每帧 13.3ms → 3.1ms，像素一致。
// 缓存键 = 物件半径 + 当前像素缩放（窗口缩放 / DPR / CS 变化时自动重画）；最多留几种尺寸。

import { SELECTION_BLUE, SELECTION_RING } from './objectRenderer';

export interface RingSpriteCanvas {
  width: number;
  height: number;
  getContext(type: '2d'): CanvasRenderingContext2D | null;
}

const MAX_SPRITES = 8;

export class SelectionRingSprites {
  private readonly sprites = new Map<string, { canvas: RingSpriteCanvas; size: number }>();
  private readonly create: (px: number) => RingSpriteCanvas;

  constructor(create?: (px: number) => RingSpriteCanvas) {
    this.create =
      create ??
      ((px) => {
        const c = document.createElement('canvas');
        c.width = px;
        c.height = px;
        return c;
      });
  }

  /** 当前缓存的尺寸种数（测试用）。 */
  get size(): number {
    return this.sprites.size;
  }

  /** 与 strokeSelectionRing 同签名：在 (x, y) 盖一个半径 radius × 1.2 的选中环。 */
  readonly draw = (ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void => {
    const t = ctx.getTransform();
    const scale = Math.hypot(t.a, t.b) || 1;
    const sprite = this.spriteFor(radius, scale);
    if (!sprite) return;
    const w = sprite.size;
    ctx.drawImage(sprite.canvas as CanvasImageSource, x - w / 2, y - w / 2, w, w);
  };

  /** 取（必要时画）精灵；size = 精灵在 osu!px 下的边长。 */
  spriteFor(radius: number, scale: number): { canvas: RingSpriteCanvas; size: number } | null {
    const key = `${radius.toFixed(3)}|${scale.toFixed(3)}`;
    const hit = this.sprites.get(key);
    if (hit) return hit;
    const r = radius * SELECTION_RING.radiusFactor;
    const half = r + SELECTION_RING.lineWidth;
    const px = Math.ceil(half * 2 * scale) + 2;
    const canvas = this.create(px);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(scale, 0, 0, scale, px / 2, px / 2);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.setLineDash([...SELECTION_RING.dash]);
    ctx.strokeStyle = SELECTION_BLUE;
    ctx.lineWidth = SELECTION_RING.lineWidth;
    ctx.stroke();
    if (this.sprites.size >= MAX_SPRITES) this.sprites.clear();
    const sprite = { canvas, size: px / scale };
    this.sprites.set(key, sprite);
    return sprite;
  }
}
