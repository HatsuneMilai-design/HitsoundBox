// 滑条节点聚焦状态机（Sound Editor Phase 7，用户 §十四/§二十二键盘流）。
// 纯函数零依赖，可单测；状态持有与订阅清理由调用方（EditorView）负责：
// Tab / Shift+Tab 在节点间循环聚焦（头→折返…→尾，越界回绕），spanCount 变化后
// 越界钳制，选择不再是「单选一条滑条」时由调用方清除（resolveNodeEditTarget
// 对陈旧聚焦值也有防御回落）。

import type { HitObject, Slider } from '../beatmap/types';
import type { HitPart } from '../playfield/sliderParts';
import { partToNodeIndex } from '../playfield/sliderParts';

/**
 * Tab 循环：current=null → 头节点（dir>0）或尾节点（dir<0）；否则取模循环
 * （边界回绕：尾→头 / 头→尾）。nodeCount≤0 → null（防御）。
 */
export function cycleNodeFocus(current: number | null, nodeCount: number, dir: 1 | -1): number | null {
  if (nodeCount <= 0) return null;
  if (current === null) return dir > 0 ? 0 : nodeCount - 1;
  return (((current + dir) % nodeCount) + nodeCount) % nodeCount;
}

/** 节点数变化后收敛（拖尾缩 span）：越界钳到末节点；null 保持 null；nodeCount≤0 → null。 */
export function clampNodeFocus(current: number | null, nodeCount: number): number | null {
  if (current === null || nodeCount <= 0) return null;
  return Math.min(current, nodeCount - 1);
}

export type NodeEditTarget =
  | { kind: 'nodes'; slider: Slider; nodeIndices: number[] }
  | { kind: 'objects' }
  | { kind: 'none' };

/**
 * W/E/R、Shift+W/E/R 路由：
 * - 聚焦节点（单/多）+ 单选同一条滑条且下标在界内 → nodes（走节点级命令，作用于全部聚焦节点）；
 * - 其余有选中（多选/非滑条/无聚焦/聚焦全越界）→ objects（物件级，现状语义）；
 * - 无选中 → none（放置默认值路径）。
 */
export function resolveNodeEditTarget(selected: readonly HitObject[], focusedNodes: number[] | null): NodeEditTarget {
  if (selected.length === 0) return { kind: 'none' };
  if (focusedNodes !== null && focusedNodes.length > 0 && selected.length === 1 && selected[0].kind === 'slider') {
    const slider = selected[0] as Slider;
    const kept = focusedNodes.filter((i) => i >= 0 && i < slider.edgeSounds.length);
    if (kept.length > 0) return { kind: 'nodes', slider, nodeIndices: kept };
  }
  return { kind: 'objects' };
}

// ---- 部位聚焦模型（2026-10-05 Playfield 直点部位编辑；2026-10-07 多节点版）----
// PartFocus 是节点聚焦（Tab 键盘流）与部位点击（Playfield/时间轴命中）的统一写口：
// - Playfield 二次点某位置 = 该位置全部叠层节点 { kind:'nodes', nodeIndices: 全部 }；
// - 时间轴物件轨道点节点圈/Tab 循环 = 单个节点 { kind:'nodes', nodeIndices: [一个] }；
// - 点身子（双端）→ body；点 circle/spinner（whole）/ 点空白 → null。
// 编辑（W/E/R、bank、Auto）作用于全部聚焦节点；收敛沿用 reconcileNodeFocus 挂点。

/** 聚焦部位：节点集合（头/折返/尾，nodeIndices 0..spanCount，升序非空）或身子。 */
export type PartFocus = { kind: 'nodes'; nodeIndices: number[] } | { kind: 'body' };

/** Playfield 部位命中 → 聚焦值（单节点版；Playfield 由调用方再扩展为重合位置集合）。 */
export function partToFocus(part: HitPart, spanCount: number): PartFocus | null {
  if (part.kind === 'body') return { kind: 'body' };
  const nodeIndex = partToNodeIndex(part, spanCount);
  return nodeIndex === null ? null : { kind: 'nodes', nodeIndices: [nodeIndex] };
}

/** Tab 循环（部位版）：以集合首节点为当前位循环，结果恒为单节点集合；body 视同无聚焦。 */
export function cyclePartFocus(current: PartFocus | null, nodeCount: number, dir: 1 | -1): PartFocus | null {
  const curIndex = current?.kind === 'nodes' ? (current.nodeIndices[0] ?? null) : null;
  const next = cycleNodeFocus(curIndex, nodeCount, dir);
  return next === null ? null : { kind: 'nodes', nodeIndices: [next] };
}

/** 收敛（部位版）：过滤越界节点（空集 → null）；body 在滑条仍在（nodeCount>0）时保持，否则清除。 */
export function clampPartFocus(current: PartFocus | null, nodeCount: number): PartFocus | null {
  if (current === null) return null;
  if (current.kind === 'body') return nodeCount > 0 ? current : null;
  const kept = current.nodeIndices.filter((i) => i >= 0 && i < nodeCount);
  return kept.length > 0 ? { kind: 'nodes', nodeIndices: kept } : null;
}

// ---- 身子聚焦路由（2026-10-07 用户定：身子聚焦按 W = 只切本体 whistle = sliderwhistle 开关）----

export type BodyEditTarget = { kind: 'body'; slider: Slider } | { kind: 'none' };

/**
 * 身子聚焦 + 单选同一条滑条 → body（W 走 toggleBodyWhistleOps，只动本体 hitSound.whistle；
 * E/R 不作用于身子——ppy 身子只有 sliderslide / sliderwhistle 两种循环）；其余 → none
 * （交给 resolveNodeEditTarget 既有路由）。
 */
export function resolveBodyEditTarget(selected: readonly HitObject[], focus: PartFocus | null): BodyEditTarget {
  if (focus?.kind !== 'body' || selected.length !== 1 || selected[0].kind !== 'slider') return { kind: 'none' };
  return { kind: 'body', slider: selected[0] as Slider };
}
