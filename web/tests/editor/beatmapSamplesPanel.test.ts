// BeatmapSamplesPanel 结构与拖拽交互测试：
// - 通过 renderBeatmapSamplesPanel 验证纯结构（仅保留序号、格子与文件清单，移除导入与应用按钮）；
// - 通过 renderToStaticMarkup 验证带 hooks 的组件挂载；
// - 验证拖拽起点 draggable、悬停提示与 drop 事件回调（移动 / 替代 / Alt 复制 / 新建序号投放区）。

import { describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BeatmapSamplesPanel,
  BeatmapSamplesPanelView,
  type BeatmapSamplesDragUiState,
  type BeatmapSamplesPanelProps,
} from '@/editor/BeatmapSamplesPanel';
import { DRAG_THRESHOLD_PX, exceedsDragThreshold } from '@/editor/hitsound/beatmapSampleTransfer';
import { buildSampleGroups } from '@/editor/hitsound/sampleGroups';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';

function flatten(node: ReactNode): ReactElement[] {
  const out: ReactElement[] = [];
  const walk = (n: ReactNode) => {
    if (n === null || n === undefined || typeof n === 'boolean') return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n === 'object' && 'type' in (n as object)) {
      const el = n as ReactElement;
      out.push(el);
      walk((el.props as { children?: ReactNode }).children);
    }
  };
  walk(node);
  return out;
}

function allText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(allText).join('');
  if (typeof node === 'object' && 'props' in (node as object)) return allText((node as ReactElement).props.children as ReactNode);
  return '';
}

const byId = (root: ReactElement, id: string) =>
  flatten(root).find((e) => (e.props as Record<string, unknown>)['data-testid'] === id);

function view(edit: (d: EditorBeatmapData) => void) {
  const d = createEmptyBeatmapData();
  d.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 80, uninherited: true, effects: 0 }];
  edit(d);
  return buildSampleGroups(d);
}

function props(overrides: Partial<BeatmapSamplesPanelProps>): BeatmapSamplesPanelProps {
  return {
    view: { groups: [], others: [] },
    onPreviewCell: () => {},
    onPreviewFile: () => {},
    onRemoveFile: () => {},
    onTransferFile: () => {},
    ...overrides,
  };
}

function dragState(overrides: Partial<BeatmapSamplesDragUiState> = {}): BeatmapSamplesDragUiState {
  return {
    draggingKey: null,
    hoverTarget: null,
    altCopy: false,
    pointerPos: null,
    onPointerDownSource: () => {},
    shouldSuppressClick: () => false,
    ...overrides,
  };
}

describe('BeatmapSamplesPanel', () => {
  it('没有任何自定义音效 → 空状态说明（全部用默认音效）', () => {
    const el = BeatmapSamplesPanelView(props({}));
    expect(allText(byId(el, 'bs-empty'))).toContain('全部使用默认音效');
  });

  it('仅保留序号与对应音效格子，无导入本机音效与应用到选中物件按钮', () => {
    const onPreviewCell = vi.fn();
    const v = view((d) => {
      d.sampleFiles = { 'soft-hitclap2': { kind: 'embedded', filename: 'soft-hitclap2.wav' } };
      d.timingPoints.push({ time: 1000, beatLength: -100, meter: 4, sampleSet: 'soft', sampleIndex: 2, volume: 70, uninherited: false, effects: 0 });
    });
    const el = BeatmapSamplesPanelView(props({ view: v, onPreviewCell }));
    const group = byId(el, 'bs-group-2')!;
    expect(allText(group)).toContain('序号 2');
    expect(allText(el)).not.toContain('导入本机音效');
    expect(allText(el)).not.toContain('应用到选中物件');
    expect(allText(el)).not.toContain('查看范围');
    expect(byId(el, 'bs-apply-2')).toBeUndefined();

    const cells = flatten(group).filter((e) => String((e.props as Record<string, unknown>)['data-testid'] ?? '').startsWith('bs-cell-2-'));
    expect(cells).toHaveLength(21);
    const clap = byId(el, 'bs-cell-2-soft-hitclap')!;
    expect((clap.props as Record<string, unknown>)['data-state']).toBe('custom');
    expect((clap.props as Record<string, unknown>).draggable).toBeUndefined();
    expect((clap.props as Record<string, unknown>)['data-bs-drop-cell']).toBe('2|soft|hitclap');
    expect((clap.props as Record<string, unknown>).onPointerDown).toBeTypeOf('function');
    const emptyCell = byId(el, 'bs-cell-2-drum-hitclap')!;
    expect((emptyCell.props as Record<string, unknown>)['data-state']).toBe('empty');
    expect((emptyCell.props as Record<string, unknown>).draggable).toBeUndefined();
    expect((emptyCell.props as Record<string, unknown>).onPointerDown).toBeUndefined();
    (clap.props as { onClick: () => void }).onClick();
    expect(onPreviewCell).toHaveBeenCalledWith('soft', 'hitclap', 2);
  });

  it('序号 1 或通用文件不占用其他序号格；缺少本序号文件统一显示横线，试听仍传自己的序号', () => {
    const onPreviewCell = vi.fn();
    const v = view((d) => {
      d.sampleFiles = {
        'soft-hitclap': { kind: 'embedded', filename: 'soft-hitclap.wav' },
        hitfinish: { kind: 'embedded', filename: 'hitfinish.wav' },
        'normal-hitnormal2': { kind: 'embedded', filename: 'normal-hitnormal2.wav' },
      };
    });
    const el = BeatmapSamplesPanelView(props({ view: v, onPreviewCell }));
    const custom = byId(el, 'bs-cell-1-soft-hitclap')!;
    expect(allText(custom)).toBe('自定义');
    for (const [bank, name] of [['soft', 'hitclap'], ['drum', 'hitfinish'], ['drum', 'hitwhistle']]) {
      const cell = byId(el, `bs-cell-2-${bank}-${name}`)!;
      const p = cell.props as Record<string, unknown>;
      expect(p['data-state']).toBe('empty');
      expect(allText(cell)).toBe('—');
      (cell.props as { onClick: () => void }).onClick();
      expect(onPreviewCell).toHaveBeenLastCalledWith(bank, name, 2);
    }
    expect(allText(byId(el, 'bs-group-2'))).not.toContain('soft-hitclap.wav');
    expect(allText(byId(el, 'bs-group-2'))).not.toContain('hitfinish.wav');
    expect(allText(byId(el, 'bs-group-2'))).toContain('normal-hitnormal2.wav');
  });

  it('本序号文件清单与自定义格子支持试听、移除和 Pointer 拖拽，播放与移除按钮阻止冒泡启动拖拽', () => {
    const onPreviewCell = vi.fn();
    const onPreviewFile = vi.fn();
    const onRemoveFile = vi.fn();
    const onPointerDownSource = vi.fn();
    const v = view((d) => {
      d.sampleFiles = {
        'soft-hitclap2': { kind: 'embedded', filename: 'soft-hitclap2.wav' },
        'normal-hitnormal2': { kind: 'library', entryKey: '/community/3|packs/kick.wav' },
        kick: { kind: 'embedded', filename: 'kick.wav' },
      };
    });
    const el = BeatmapSamplesPanelView({
      ...props({ view: v, onPreviewCell, onPreviewFile, onRemoveFile }),
      drag: dragState({ onPointerDownSource }),
    });
    const file1 = byId(el, 'bs-file-soft-hitclap2')!;
    const fileKick = byId(el, 'bs-file-kick')!;
    expect((file1.props as Record<string, unknown>).draggable).toBeUndefined();
    expect((file1.props as Record<string, unknown>).onPointerDown).toBeTypeOf('function');
    expect((fileKick.props as Record<string, unknown>).draggable).toBeUndefined();
    expect((fileKick.props as Record<string, unknown>).onPointerDown).toBeTypeOf('function');

    const playBtn = byId(el, 'bs-file-play-soft-hitclap2')!;
    const stopPlay = vi.fn();
    (playBtn.props as { onPointerDown: (e: { stopPropagation: () => void }) => void }).onPointerDown({
      stopPropagation: stopPlay,
    });
    expect(stopPlay).toHaveBeenCalledOnce();
    (playBtn.props as { onClick: () => void }).onClick();
    expect(onPreviewFile).toHaveBeenCalledWith('soft-hitclap2');

    const removeBtn = byId(el, 'bs-file-remove-normal-hitnormal2')!;
    const stopRemove = vi.fn();
    (removeBtn.props as { onPointerDown: (e: { stopPropagation: () => void }) => void }).onPointerDown({
      stopPropagation: stopRemove,
    });
    expect(stopRemove).toHaveBeenCalledOnce();
    (removeBtn.props as { onClick: () => void }).onClick();
    expect(onRemoveFile).toHaveBeenCalledWith('normal-hitnormal2');

    expect((byId(el, 'bs-cell-2-drum-hitfinish')!.props as Record<string, unknown>)['data-bs-drop-cell']).toBe(
      '2|drum|hitfinish',
    );

    // 真正发生拖拽后松手抑制紧随的 click，未拖拽时正常预览
    const suppressedEl = BeatmapSamplesPanelView({
      ...props({ view: v, onPreviewCell }),
      drag: dragState({ shouldSuppressClick: () => true }),
    });
    (byId(suppressedEl, 'bs-cell-2-soft-hitclap')!.props as { onClick: () => void }).onClick();
    expect(onPreviewCell).not.toHaveBeenCalled();

    (byId(el, 'bs-cell-2-soft-hitclap')!.props as { onClick: () => void }).onClick();
    expect(onPreviewCell).toHaveBeenCalledWith('soft', 'hitclap', 2);
  });

  it('拖动规范序号音效时底部出现「拖入新建序号 N」投放区，Alt 复制态与悬浮胶囊正常渲染', () => {
    const v = view((d) => {
      d.sampleFiles = { 'soft-hitclap': { kind: 'embedded', filename: 'soft-hitclap.wav' } };
    });
    const idleEl = BeatmapSamplesPanelView({ ...props({ view: v }), drag: dragState({ draggingKey: null }) });
    expect(byId(idleEl, 'bs-drop-new-group')).toBeUndefined();

    const dragEl = BeatmapSamplesPanelView({
      ...props({ view: v }),
      drag: dragState({ draggingKey: 'soft-hitclap', altCopy: true, pointerPos: { x: 100, y: 200 } }),
    });
    const newGroup = byId(dragEl, 'bs-drop-new-group')!;
    expect(allText(newGroup)).toContain('拖入新建序号 2（复制）');
    expect((newGroup.props as Record<string, unknown>)['data-bs-drop-group']).toBe('2|new-group-2');

    const pill = byId(dragEl, 'bs-drag-pill')!;
    expect(allText(pill)).toContain('soft-hitclap');
    expect(allText(pill)).toContain('复制');

    // 非规范文件名（others）不生成新建序号投放区（需拖进具体格子）
    const othersOnly = view((d) => {
      d.sampleFiles = { kick: { kind: 'embedded', filename: 'kick.wav' } };
    });
    const othersDragEl = BeatmapSamplesPanelView({
      ...props({ view: othersOnly }),
      drag: dragState({ draggingKey: 'kick' }),
    });
    expect(byId(othersDragEl, 'bs-drop-new-group')).toBeUndefined();
  });

  it('exceedsDragThreshold 仅在移动距离达到阈值时触发拖拽', () => {
    expect(DRAG_THRESHOLD_PX).toBe(6);
    expect(exceedsDragThreshold(10, 10, 10, 10)).toBe(false);
    expect(exceedsDragThreshold(0, 0, 3, 4)).toBe(false); // 5px < 6px
    expect(exceedsDragThreshold(0, 0, 5.9, 0)).toBe(false);
    expect(exceedsDragThreshold(0, 0, 6, 0)).toBe(true);
    expect(exceedsDragThreshold(0, 0, 4, 5)).toBe(true); // ~6.4px >= 6px
  });

  it('带 hooks 的 BeatmapSamplesPanel 组件可正常 SSR 渲染，并随卡片宽度自适应 2 / 3 列', () => {
    const v = view((d) => {
      d.sampleFiles = { 'normal-hitnormal2': { kind: 'embedded', filename: 'normal-hitnormal2.wav' } };
    });
    const html = renderToStaticMarkup(createElement(BeatmapSamplesPanel, props({ view: v })));
    expect(html).toContain('序号 2');
    expect(html).toContain('@min-[560px]:grid-cols-2');
    expect(html).toContain('@min-[860px]:grid-cols-3');
    expect(html).not.toContain('导入本机音效');
    expect(html).not.toContain('应用到选中物件');
  });
});
