// 物件外观比判定半径小一圈（2026-10-09 用户对比 osu!stable：「间距不对」）。
// 原因：stable 默认皮肤的打击圆贴图四周有透明留白，看得见的圆约为判定半径的 92%；我们原先按判定半径画，
// 相邻、几乎相切的圆就贴在一起（如 MIMI 144816 / 144903 两圈：圆心距 72.53，判定直径 72.99）。
// 修：外观（圆、滑条头尾圈、身子、球、跟随圈、缩圈、刻度、选中圈）整体 × SKIN_VISUAL_SCALE；判定半径不变。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { circleRadius } from '@/editor/core/difficulty';
import { SKIN_VISUAL_SCALE, visualCircleRadius } from '@/editor/playfield/objectSkin';

describe('物件外观半径', () => {
  it('外观半径 = 判定半径 × 0.92（stable 默认皮肤贴图留白）', () => {
    expect(SKIN_VISUAL_SCALE).toBe(0.92);
    expect(visualCircleRadius(circleRadius(4))).toBeCloseTo(circleRadius(4) * 0.92, 6);
  });

  it('MIMI 144816 (276,0) 与 144903 (257,70)：按判定半径画会重叠，按外观半径留出约 5 osu!px 的缝（与 stable 截图一致）', () => {
    const d = Math.hypot(276 - 257, 0 - 70);
    const hit = circleRadius(4);
    expect(d - 2 * hit).toBeLessThan(0);
    expect(d - 2 * visualCircleRadius(hit)).toBeGreaterThan(5);
  });

  it('游玩区把外观半径交给渲染（圆、预览），判定仍用标准半径（sliderParts 未改动）', () => {
    const root = resolve(__dirname, '../..');
    const canvas = readFileSync(resolve(root, '../packages/shared/src/editor/playfield/PlayfieldCanvas.ts'), 'utf8');
    expect(canvas.match(/visualCircleRadius\(this\.derived\.circleRadius\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    const parts = readFileSync(resolve(root, '../packages/shared/src/editor/playfield/sliderParts.ts'), 'utf8');
    expect(parts).not.toContain('visualCircleRadius');
  });
});
