// BeatmapSamplesPanel 结构、组合胶囊、长悬停叠加、右键移除与拖拽交互测试（双端同步）

import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import {
  BeatmapSamplesPanel,
  BeatmapSamplesPanelView,
  type BeatmapSamplesDragUiState,
  type BeatmapSamplesPanelProps,
} from '@/editor/BeatmapSamplesPanel';
import { SOUND_ENTRY_DRAG_TYPE, encodeSoundEntryDrag } from '@/editor/hitsound/addSample';
import {
  DRAG_THRESHOLD_PX,
  computeCompositeTrayPosition,
  computeDragPillPosition,
  exceedsDragThreshold,
} from '@/editor/hitsound/beatmapSampleTransfer';
import { COMBINE_DWELL_MS } from '@/editor/hitsound/compositeSamples';
import { buildSampleGroups } from '@/editor/hitsound/sampleGroups';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';

const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom');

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
  if (typeof node === 'object' && 'props' in (node as object)) {
    return allText((node as ReactElement<{ children?: ReactNode }>).props.children);
  }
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
    onTransferSample: () => {},
    ...overrides,
  };
}

function dragState(overrides: Partial<BeatmapSamplesDragUiState> = {}): BeatmapSamplesDragUiState {
  return {
    draggingKey: null,
    draggingSource: null,
    hoverTarget: null,
    dwellCombineTarget: null,
    altCopy: false,
    pointerPos: null,
    onPointerDownSource: () => {},
    shouldSuppressClick: () => false,
    ...overrides,
  };
}

function makePointerEvent(
  win: { MouseEvent: typeof MouseEvent },
  type: string,
  opts: { button?: number; clientX?: number; clientY?: number; altKey?: boolean; bubbles?: boolean } = {},
): Event {
  const ev = new win.MouseEvent(type, {
    bubbles: opts.bubbles ?? true,
    cancelable: true,
    button: opts.button ?? 0,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
    altKey: opts.altKey ?? false,
  });
  Object.defineProperty(ev, 'pointerId', { value: 1 });
  return ev;
}

describe('BeatmapSamplesPanel', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function mountPanel(panelProps: BeatmapSamplesPanelProps) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
    const win = dom.window;
    const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', win.document);
    vi.stubGlobal('Element', win.Element);
    vi.stubGlobal('Node', win.Node);
    vi.stubGlobal('MouseEvent', win.MouseEvent);
    vi.stubGlobal('KeyboardEvent', win.KeyboardEvent);

    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(BeatmapSamplesPanel, panelProps));
    });
    cleanups.push(async () => {
      await act(async () => {
        root.unmount();
      });
      win.close();
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    });
    return {
      win,
      doc: win.document,
      container,
      rerender: async (nextProps: BeatmapSamplesPanelProps) => {
        await act(async () => {
          root.render(createElement(BeatmapSamplesPanel, nextProps));
        });
      },
    };
  }

  it('没有任何自定义音效 → 空状态说明（全部用默认音效）', () => {
    const el = BeatmapSamplesPanelView(props({}));
    expect(allText(byId(el, 'bs-empty'))).toContain('全部使用默认音效');
  });

  it('3x7 仅自定义格子可拖拽，禁用转移回调时不绑定 pointerdown', () => {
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

    const cells = flatten(group).filter((e) => String((e.props as Record<string, unknown>)['data-testid'] ?? '').startsWith('bs-cell-2-'));
    expect(cells).toHaveLength(21);
    const clap = byId(el, 'bs-cell-2-soft-hitclap')!;
    expect((clap.props as Record<string, unknown>)['data-state']).toBe('custom');
    expect((clap.props as Record<string, unknown>)['data-bs-drop-cell']).toBe('2|soft|hitclap');
    expect((clap.props as Record<string, unknown>).onPointerDown).toBeTypeOf('function');

    const emptyCell = byId(el, 'bs-cell-2-drum-hitclap')!;
    expect((emptyCell.props as Record<string, unknown>)['data-state']).toBe('empty');
    expect((emptyCell.props as Record<string, unknown>).onPointerDown).toBeUndefined();
    expect((emptyCell.props as Record<string, unknown>).className).not.toContain('cursor-grab');
    expect(allText(emptyCell)).toBe('—');

    (clap.props as { onClick: () => void }).onClick();
    expect(onPreviewCell).toHaveBeenCalledWith('soft', 'hitclap', 2);

    const readOnlyEl = BeatmapSamplesPanelView(
      props({ view: v, onTransferFile: undefined, onTransferSample: undefined }),
    );
    expect((byId(readOnlyEl, 'bs-cell-2-soft-hitclap')!.props as Record<string, unknown>).onPointerDown).toBeUndefined();
    expect((byId(readOnlyEl, 'bs-cell-2-drum-hitclap')!.props as Record<string, unknown>).onPointerDown).toBeUndefined();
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
  });

  it('组合音效胶囊正确渲染粉色圆点（2-5 全圆点、6-8 示 4 圆点 + +N），已挂载组合音效不在下方文件行显示', () => {
    const v = view((d) => {
      d.sampleFiles = {
        'normal-hitnormal': {
          kind: 'composite',
          layers: [
            { kind: 'embedded', filename: 'a.wav' },
            { kind: 'library', entryKey: '/sounds|kicks/b.wav' },
            { kind: 'default', bank: 'soft', name: 'hitnormal' },
          ],
        },
        'soft-hitwhistle': {
          kind: 'composite',
          layers: Array.from({ length: 7 }, (_, i) => ({ kind: 'embedded' as const, filename: `l${i}.wav` })),
        },
        'drum-hitclap': {
          kind: 'default',
          bank: 'normal',
          name: 'hitclap',
        },
      };
    });

    const el = BeatmapSamplesPanelView(props({ view: v }));
    const comp3 = byId(el, 'bs-cell-1-normal-hitnormal')!;
    expect((comp3.props as Record<string, unknown>)['data-state']).toBe('composite');
    expect((comp3.props as Record<string, unknown>)['data-layers']).toBe(3);
    const dots3 = byId(el, 'bs-composite-dots-normal-hitnormal')!;
    expect(flatten(dots3).filter((e) => (e.props as Record<string, unknown>).className === 'hsb-bs-dot')).toHaveLength(3);
    expect(allText(dots3)).toBe('');

    const comp7 = byId(el, 'bs-cell-1-soft-hitwhistle')!;
    expect((comp7.props as Record<string, unknown>)['data-layers']).toBe(7);
    const dots7 = byId(el, 'bs-composite-dots-soft-hitwhistle')!;
    expect(flatten(dots7).filter((e) => (e.props as Record<string, unknown>).className === 'hsb-bs-dot')).toHaveLength(4);
    expect(allText(dots7)).toBe('+3');

    expect(byId(el, 'bs-file-normal-hitnormal')).toBeUndefined();
    expect(byId(el, 'bs-file-soft-hitwhistle')).toBeUndefined();
    expect(allText(byId(el, 'bs-file-drum-hitclap'))).toContain('默认 · normal-hitclap');
  });

  it('组合音效展开后支持单层左键试听与右键移除，胶囊右键移除整格（自定义/组合均支持）', () => {
    const onPreviewCell = vi.fn();
    const onRemoveFile = vi.fn();
    const onPreviewCompositeLayer = vi.fn();
    const onRemoveCompositeLayer = vi.fn();
    const v = view((d) => {
      d.sampleFiles = {
        'normal-hitnormal': {
          kind: 'composite',
          layers: [
            { kind: 'embedded', filename: 'a.wav' },
            { kind: 'library', entryKey: '/sounds|snare.wav' },
          ],
        },
        'soft-hitclap': { kind: 'embedded', filename: 'clap.wav' },
      };
    });

    const el = BeatmapSamplesPanelView({
      ...props({ view: v, onPreviewCell, onRemoveFile, onPreviewCompositeLayer, onRemoveCompositeLayer }),
      drag: dragState({ hoveredCompositeKey: 'normal-hitnormal' }),
    });

    const tray = byId(el, 'bs-composite-tray-normal-hitnormal')!;
    expect((tray.props as Record<string, unknown>)['data-open']).toBe('true');

    // 单击组合胶囊 -> 同时预览全层
    (byId(el, 'bs-cell-1-normal-hitnormal')!.props as { onClick: () => void }).onClick();
    expect(onPreviewCell).toHaveBeenCalledWith('normal', 'hitnormal', 1);

    // 左键单层 -> 预览单层且阻止冒泡
    const layer1 = byId(el, 'bs-composite-layer-normal-hitnormal-1')!;
    const stopLayer = vi.fn();
    (layer1.props as { onClick: (e: { stopPropagation: () => void }) => void }).onClick({ stopPropagation: stopLayer });
    expect(stopLayer).toHaveBeenCalledOnce();
    expect(onPreviewCompositeLayer).toHaveBeenCalledWith('normal-hitnormal', 1);
    expect(onPreviewCell).toHaveBeenCalledTimes(1);

    // 右键单层 -> 移除单层
    const prevLayer = vi.fn();
    const stopLayerCtx = vi.fn();
    (layer1.props as { onContextMenu: (e: { preventDefault: () => void; stopPropagation: () => void }) => void }).onContextMenu({
      preventDefault: prevLayer,
      stopPropagation: stopLayerCtx,
    });
    expect(prevLayer).toHaveBeenCalledOnce();
    expect(stopLayerCtx).toHaveBeenCalledOnce();
    expect(onRemoveCompositeLayer).toHaveBeenCalledWith('normal-hitnormal', 1);

    // 右键普通自定义胶囊 & 组合胶囊主体 -> 移除整格
    const prevCustom = vi.fn();
    const stopCustom = vi.fn();
    (byId(el, 'bs-cell-1-soft-hitclap')!.props as { onContextMenu: (e: { preventDefault: () => void; stopPropagation: () => void }) => void }).onContextMenu({
      preventDefault: prevCustom,
      stopPropagation: stopCustom,
    });
    expect(prevCustom).toHaveBeenCalledOnce();
    expect(onRemoveFile).toHaveBeenCalledWith('soft-hitclap');

    const prevComp = vi.fn();
    (byId(el, 'bs-cell-1-normal-hitnormal')!.props as { onContextMenu: (e: { preventDefault: () => void; stopPropagation: () => void }) => void }).onContextMenu({
      preventDefault: prevComp,
      stopPropagation: vi.fn(),
    });
    expect(prevComp).toHaveBeenCalledOnce();
    expect(onRemoveFile).toHaveBeenCalledWith('normal-hitnormal');
  });

  it('上方自定义和组合胶囊右键只卸下，下方已挂载行 × 仍然删除', async () => {
    const onUnmountCell = vi.fn();
    const onRemoveFile = vi.fn();
    const v = view(d => {
      const layer = { kind: 'embedded' as const, filename: 'kick.wav' };
      d.sampleFiles['soft-hitclap'] = layer;
      d.sampleFiles['normal-hitnormal'] = { kind: 'composite', layers: [layer, layer] };
    });
    const { win, doc } = await mountPanel(props({ view: v, onUnmountCell, onRemoveFile }));
    for (const key of ['soft-hitclap', 'normal-hitnormal']) {
      await act(async () => {
        doc.querySelector(`[data-testid="bs-cell-1-${key}"]`).dispatchEvent(
          new win.MouseEvent('contextmenu', { bubbles: true, button: 2 }));
      });
    }
    expect(onUnmountCell.mock.calls).toEqual([['soft-hitclap'], ['normal-hitnormal']]);
    expect(onRemoveFile).not.toHaveBeenCalled();
    await act(async () => { doc.querySelector('[data-testid="bs-file-remove-soft-hitclap"]').click(); });
    expect(onRemoveFile).toHaveBeenCalledExactlyOnceWith('soft-hitclap');
    expect(onUnmountCell).toHaveBeenCalledTimes(2);
  });

  const stashed = { id: 's1', groupIndex: 2, originKey: 'soft-hitclap2',
    source: { kind: 'embedded' as const, filename: 'clap.wav' } };

  it.each(['mounted', 'stashed'])('旧音效库条目在 %s 行只显示槽位文件名', state => {
    const data = createEmptyBeatmapData();
    const source = { kind: 'library', entryKey: 'base|dir/electronic00.wav' } as const;
    const originKey = 'soft-hitfinish';
    if (state === 'mounted') data.sampleFiles[originKey] = source;
    const stash = state === 'stashed' ? [{ id: 's1', groupIndex: 1, originKey, source }] : [];
    const el = BeatmapSamplesPanelView({
      ...props({ view: buildSampleGroups(data, stash) }), drag: dragState(),
    });
    const row = byId(el, state === 'mounted' ? 'bs-file-soft-hitfinish' : 'bs-stashed-s1')!;
    expect(allText(row)).toContain('soft-hitfinish.wav');
    expect(renderToStaticMarkup(row)).not.toContain('electronic00.wav · 音效库');
  });

  it('已挂载行、未挂载行和组合展开层隐藏内嵌文件的防重名后缀', () => {
    const source = { kind: 'embedded', filename: 'soft-hitclap__2.wav' } as const;
    const data = createEmptyBeatmapData();
    data.sampleFiles['soft-hitclap'] = source;
    data.sampleFiles['normal-hitnormal'] = {
      kind: 'composite', layers: [source, { kind: 'library', entryKey: '/sounds|snare.wav' }],
    };
    const el = BeatmapSamplesPanelView({
      ...props({ view: buildSampleGroups(data, [{ ...stashed, source }]) }),
      drag: dragState({ hoveredCompositeKey: 'normal-hitnormal' }),
    });

    for (const id of ['bs-file-soft-hitclap', 'bs-stashed-s1', 'bs-composite-layer-normal-hitnormal-0']) {
      const row = byId(el, id)!;
      expect(allText(row), id).toContain('soft-hitclap.wav');
      expect(renderToStaticMarkup(row), id).not.toContain('__2');
    }
  });

  it('组内及其他未挂载行（含未挂载组合音效）显示标签，▶ 和 × 按 ID 分别试听和删除', async () => {
    const onPreviewStashedSample = vi.fn();
    const onDismissStashedSample = vi.fn();
    const onRemoveFile = vi.fn();
    const other = { ...stashed, id: 's2', groupIndex: null, originKey: 'clap' };
    const stashedComposite = {
      id: 's3',
      groupIndex: 2,
      originKey: 'drum-hitnormal2',
      source: {
        kind: 'composite' as const,
        layers: [
          { kind: 'embedded' as const, filename: 'a.wav' },
          { kind: 'embedded' as const, filename: 'b.wav' },
        ],
      },
    };
    const { doc } = await mountPanel(props({
      view: buildSampleGroups(createEmptyBeatmapData(), [stashed, other, stashedComposite]),
      onPreviewStashedSample, onDismissStashedSample, onRemoveFile,
    }));
    for (const { id } of [stashed, other, stashedComposite]) {
      const row = doc.querySelector(`[data-testid="bs-stashed-${id}"]`);
      expect(row?.textContent).toContain('未挂载');
      const play = row.querySelector(`[data-testid="bs-stashed-play-${id}"]`);
      const remove = row.querySelector(`[data-testid="bs-stashed-remove-${id}"]`);
      expect(play.textContent).toBe('▶');
      expect(remove.textContent).toBe('×');
      await act(async () => { play.click(); remove.click(); });
      expect(onPreviewStashedSample).toHaveBeenLastCalledWith(id);
      expect(onDismissStashedSample).toHaveBeenLastCalledWith(id);
    }
    expect(doc.querySelector('[data-testid="bs-stashed-s3"]')?.textContent).toContain('组合音效（2 个）');
    expect(onRemoveFile).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'bs-cell-2-soft-hitclap', bank: 'soft', dwell: 0, action: 'replace' },
    { id: 'bs-cell-2-soft-hitclap', bank: 'soft', dwell: 420, action: 'replace' },
    { id: 'bs-cell-2-drum-hitclap', bank: 'drum', dwell: 419, action: 'replace' },
    { id: 'bs-cell-2-drum-hitclap', bank: 'drum', dwell: 420, action: 'combine' },
    { id: 'bs-drop-new-group', bank: null, dwell: 420, action: 'replace' },
  ])('未挂载行拖到 $id 悬停 $dwell ms 后提交 $action', async ({ id, bank, dwell, action }) => {
    vi.useFakeTimers();
    const onTransferSample = vi.fn();
    const data = createEmptyBeatmapData();
    data.sampleFiles['drum-hitclap2'] = { kind: 'embedded', filename: 'drum.wav' };
    const { win, doc } = await mountPanel(props({
      view: buildSampleGroups(data, [stashed]), onTransferSample,
    }));
    const row = doc.querySelector('[data-testid="bs-stashed-s1"]');
    await act(async () => { row.dispatchEvent(makePointerEvent(win, 'pointerdown')); });
    doc.elementsFromPoint = () => Array.from(doc.querySelectorAll(`[data-testid="${id}"]`));
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 8 })); });
    expect(doc.querySelector('[data-testid="bs-drop-new-group"]')?.textContent).toContain('拖入新建序号 3');
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 12 })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(dwell); });
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 12 })); });
    expect(onTransferSample).toHaveBeenCalledExactlyOnceWith(
      { kind: 'stashed', stashId: stashed.id, originKey: stashed.originKey, source: stashed.source, label: 'clap.wav' },
      bank ? { kind: 'cell', bank, name: 'hitclap', index: 2 } : { kind: 'group', index: 3 }, 'move', action,
    );
    expect(onTransferSample.mock.calls[0][0].source).not.toBe(stashed.source);
  });

  async function pressCompositeLayer() {
    const onTransferSample = vi.fn();
    const onPreviewCompositeLayer = vi.fn();
    const source = { kind: 'composite' as const, layers: [
      { kind: 'embedded' as const, filename: 'a.wav' }, { kind: 'embedded' as const, filename: 'clap.wav' },
    ] };
    const v = view(d => {
      d.sampleFiles['normal-hitnormal'] = source;
      d.sampleFiles['drum-hitclap'] = { kind: 'embedded', filename: 'drum.wav' };
    });
    const { win, doc, rerender } = await mountPanel(props({ view: v, onTransferSample, onPreviewCompositeLayer }));
    const capsule = doc.querySelector('[data-testid="bs-cell-1-normal-hitnormal"]')!;
    const tray = doc.querySelector('[data-testid="bs-composite-tray-normal-hitnormal"]')!;
    const layer = doc.querySelector('[data-testid="bs-composite-layer-normal-hitnormal-1"]')!;
    const target = doc.querySelector('[data-testid="bs-cell-1-drum-hitclap"]')!;
    doc.elementsFromPoint = () => [target];
    await act(async () => {
      capsule.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
    });
    expect(tray.getAttribute('data-open')).toBe('true');
    await act(async () => {
      layer.dispatchEvent(makePointerEvent(win, 'pointerdown'));
    });
    return { win, doc, rerender, source, tray, layer, target, onTransferSample, onPreviewCompositeLayer };
  }

  it.each([
    { dwell: 419, altKey: false, mode: 'move', action: 'replace' },
    { dwell: 420, altKey: true, mode: 'copy', action: 'combine' },
  ])('从展开列表拖出单层，悬停 $dwell ms 后提交 $mode / $action', async ({ dwell, altKey, mode, action }) => {
    vi.useFakeTimers();
    const { win, doc, source, tray, layer, target, onTransferSample, onPreviewCompositeLayer } = await pressCompositeLayer();
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 7 }));
    });
    expect(tray.getAttribute('data-open')).toBe('false');
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')?.textContent).toContain('clap.wav');
    expect(doc.querySelector('[data-testid="bs-drop-new-group"]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(dwell); });
    expect(target.getAttribute('data-dwell-combine')).toBe(action === 'combine' ? 'true' : null);
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 7, altKey }));
      layer.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    expect(onTransferSample).toHaveBeenCalledExactlyOnceWith(
      { kind: 'composite-layer', sourceKey: 'normal-hitnormal', layerIndex: 1, label: 'clap.wav', expectedSource: source },
      { kind: 'cell', bank: 'drum', name: 'hitclap', index: 1 }, mode, action,
    );
    expect(onTransferSample.mock.calls[0][0].expectedSource.layers).not.toBe(source.layers);
    expect(onPreviewCompositeLayer).not.toHaveBeenCalled();
  });

  it.each(['pointermove', 'pointerup'])('拖动期间撤销改变组合，%s 检测到快照过期并取消提交', async event => {
    const { win, doc, rerender, onTransferSample } = await pressCompositeLayer();
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 7 })); });
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')).not.toBeNull();
    const restored = view(d => {
      d.sampleFiles['normal-hitnormal'] = { kind: 'composite', layers: [
        { kind: 'embedded', filename: 'clap.wav' }, { kind: 'embedded', filename: 'a.wav' },
      ] };
    });
    await rerender(props({ view: restored, onTransferSample }));
    if (event === 'pointermove') {
      await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 9 })); });
      expect(doc.querySelector('[data-testid="bs-drag-pill"]')).toBeNull();
    }
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 9 })); });
    expect(onTransferSample).not.toHaveBeenCalled();
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')).toBeNull();
  });

  it.each([5, 7])('单层按下后移动 %i px，Escape 关闭浮层、取消跟踪并阻止全局快捷键', async clientX => {
    const { win, doc, tray, onTransferSample } = await pressCompositeLayer();
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX })); });
    expect(tray.getAttribute('data-open')).toBe(clientX < 6 ? 'true' : 'false');
    expect(Boolean(doc.querySelector('[data-testid="bs-drag-pill"]'))).toBe(clientX >= 6);

    const panel = doc.querySelector('[data-testid="bs-panel"]')!;
    expect(panel.getAttribute('data-bs-tracking')).toBe('true');

    const globalKeydown = vi.fn();
    win.addEventListener('keydown', globalKeydown);
    const escape = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => { doc.body.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(globalKeydown).not.toHaveBeenCalled();
    expect(panel.getAttribute('data-bs-tracking')).toBeNull();
    expect(tray.getAttribute('data-open')).toBe('false');
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')).toBeNull();
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 20 })); });
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')).toBeNull();
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 20 })); });
    expect(onTransferSample).not.toHaveBeenCalled();
  });

  it('单层移动未达阈值仍可点击试听，右键只移除该层', async () => {
    const onTransferSample = vi.fn();
    const onPreviewCompositeLayer = vi.fn();
    const onRemoveCompositeLayer = vi.fn();
    const v = view(d => {
      d.sampleFiles['normal-hitnormal'] = { kind: 'composite', layers: [
        { kind: 'embedded', filename: 'a.wav' }, { kind: 'embedded', filename: 'clap.wav' },
      ] };
    });
    const { win, doc } = await mountPanel(props({ view: v, onTransferSample, onPreviewCompositeLayer, onRemoveCompositeLayer }));
    const wrap = doc.querySelector('[data-bs-composite-wrap="normal-hitnormal"]')!;
    const layer = doc.querySelector('[data-testid="bs-composite-layer-normal-hitnormal-0"]')!;
    await act(async () => { wrap.dispatchEvent(new win.MouseEvent('mouseover', { bubbles: true })); });
    await act(async () => { layer.dispatchEvent(makePointerEvent(win, 'pointerdown')); });
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 5 })); });
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')).toBeNull();
    expect(doc.querySelector('[data-testid="bs-composite-tray-normal-hitnormal"]')?.getAttribute('data-open')).toBe('true');
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 5 }));
      layer.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      layer.dispatchEvent(makePointerEvent(win, 'pointerdown', { button: 2 }));
      layer.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, button: 2 }));
    });
    expect(onPreviewCompositeLayer).toHaveBeenCalledExactlyOnceWith('normal-hitnormal', 0);
    expect(onRemoveCompositeLayer).toHaveBeenCalledExactlyOnceWith('normal-hitnormal', 0);
    expect(onTransferSample).not.toHaveBeenCalled();
  });

  it('默认横线格按下并移动不启动拖拽，松手不提交转移', async () => {
    const onTransferSample = vi.fn();
    const v = view(d => { d.sampleFiles['normal-hitnormal'] = { kind: 'embedded', filename: 'hit.wav' }; });
    const { win, doc } = await mountPanel(props({ view: v, onTransferSample }));
    const empty = doc.querySelector('[data-testid="bs-cell-1-soft-hitnormal"]')!;
    doc.elementsFromPoint = () => [doc.querySelector('[data-testid="bs-cell-1-normal-hitnormal"]')!];
    await act(async () => { empty.dispatchEvent(makePointerEvent(win, 'pointerdown')); });
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 20 })); });
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')).toBeNull();
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 20 })); });
    expect(onTransferSample).not.toHaveBeenCalled();
  });

  it.each([
    { bank: 'soft', dwell: COMBINE_DWELL_MS, altKey: false, action: 'replace' },
    { bank: 'drum', dwell: COMBINE_DWELL_MS - 1, altKey: false, action: 'replace' },
    { bank: 'drum', dwell: COMBINE_DWELL_MS, altKey: true, action: 'combine' },
  ])('自定义格拖到 $bank-hitclap 悬停 $dwell ms 后提交 $action', async ({ bank, dwell, altKey, action }) => {
    vi.useFakeTimers();
    const onTransferSample = vi.fn();
    const v = view(d => {
      d.sampleFiles['normal-hitnormal'] = { kind: 'embedded', filename: 'hit.wav' };
      d.sampleFiles['drum-hitclap'] = { kind: 'embedded', filename: 'drum.wav' };
    });
    const { win, doc } = await mountPanel(props({ view: v, onTransferSample }));
    const src = doc.querySelector('[data-testid="bs-cell-1-normal-hitnormal"]')!;
    const dst = doc.querySelector(`[data-testid="bs-cell-1-${bank}-hitclap"]`)!;
    doc.elementsFromPoint = () => [dst];
    await act(async () => { src.dispatchEvent(makePointerEvent(win, 'pointerdown')); });
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 20, altKey }));
      await vi.advanceTimersByTimeAsync(dwell);
    });
    expect(doc.querySelector('[data-testid="bs-drag-pill"]')).not.toBeNull();
    expect(dst.getAttribute('data-dwell-combine')).toBe(action === 'combine' ? 'true' : null);
    if (action === 'combine') {
      expect(dst.querySelector('[data-testid="bs-combine-preview-dots-drum-hitclap"]')).not.toBeNull();
    } else {
      expect(doc.querySelector('[data-testid^="bs-combine-preview-dots-"]')).toBeNull();
    }
    await act(async () => { win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 20, altKey })); });
    expect(onTransferSample).toHaveBeenCalledExactlyOnceWith(
      { kind: 'cell-key', sourceKey: 'normal-hitnormal' },
      { kind: 'cell', bank, name: 'hitclap', index: 1 }, altKey ? 'copy' : 'move', action,
    );
  });

  it.each([
    { bank: 'soft', name: 'hitwhistle', dwell: COMBINE_DWELL_MS, action: 'replace' },
    { bank: 'normal', name: 'hitnormal', dwell: COMBINE_DWELL_MS - 1, action: 'replace' },
    { bank: 'normal', name: 'hitnormal', dwell: COMBINE_DWELL_MS, action: 'combine' },
  ])('音效库 HTML5 拖入 $bank-$name 悬停 $dwell ms 后提交 $action，阻止冒泡到 EditorView', async ({ bank, name, dwell, action }) => {
    vi.useFakeTimers();
    const onTransferSample = vi.fn();
    const parentDrop = vi.fn();
    const v = view((d) => {
      d.sampleFiles = { 'normal-hitnormal': { kind: 'embedded', filename: 'hit.wav' } };
    });
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
    const win = dom.window;
    const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', win.document);
    vi.stubGlobal('Element', win.Element);
    vi.stubGlobal('Node', win.Node);
    vi.stubGlobal('MouseEvent', win.MouseEvent);
    vi.stubGlobal('KeyboardEvent', win.KeyboardEvent);

    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    win.document.body.addEventListener('drop', parentDrop);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement('div', { onDrop: parentDrop }, createElement(BeatmapSamplesPanel, props({ view: v, onTransferSample }))),
      );
    });
    cleanups.push(async () => {
      await act(async () => {
        root.unmount();
      });
      win.close();
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    });

    const targetCell = win.document.querySelector(`[data-testid="bs-cell-1-${bank}-${name}"]`)!;

    const makeDragEvt = (type: string, entryKey = '/sounds|kicks/snare.wav') => {
      const ev = new win.Event(type, { bubbles: true, cancelable: true });
      const raw = encodeSoundEntryDrag({ entryKey, name: 'snare.wav' });
      Object.defineProperty(ev, 'dataTransfer', {
        value: {
          types: [SOUND_ENTRY_DRAG_TYPE],
          dropEffect: 'none',
          getData: (t: string) => (t === SOUND_ENTRY_DRAG_TYPE ? raw : ''),
        },
      });
      return ev;
    };

    await act(async () => {
      targetCell.dispatchEvent(makeDragEvt('dragover'));
      await vi.advanceTimersByTimeAsync(dwell);
    });
    expect(targetCell.getAttribute('data-dwell-combine')).toBe(action === 'combine' ? 'true' : null);
    await act(async () => {
      targetCell.dispatchEvent(makeDragEvt('drop', '/sounds|kicks/hat.wav'));
    });
    expect(parentDrop).not.toHaveBeenCalled();
    expect(onTransferSample).toHaveBeenCalledExactlyOnceWith(
      { kind: 'library', entryKey: '/sounds|kicks/hat.wav' },
      { kind: 'cell', bank, name, index: 1 }, 'copy', action,
    );
  });

  it('组合胶囊悬停展开与移开缓冲收回；双击锁定展开并支持 Escape 或点外部关闭', async () => {
    vi.useFakeTimers();
    const v = view((d) => {
      d.sampleFiles = {
        'normal-hitnormal': {
          kind: 'composite',
          layers: [
            { kind: 'embedded', filename: 'a.wav' },
            { kind: 'embedded', filename: 'b.wav' },
          ],
        },
      };
    });
    const { win, doc } = await mountPanel(props({ view: v }));
    const wrap = doc.querySelector('[data-bs-composite-wrap="normal-hitnormal"]')!;
    const capsule = doc.querySelector('[data-testid="bs-cell-1-normal-hitnormal"]')!;
    const tray = doc.querySelector('[data-testid="bs-composite-tray-normal-hitnormal"]')!;

    expect(tray.getAttribute('data-open')).toBe('false');

    await act(async () => {
      wrap.dispatchEvent(new win.MouseEvent('mouseover', { bubbles: true }));
    });
    expect(tray.getAttribute('data-open')).toBe('true');

    await act(async () => {
      wrap.dispatchEvent(new win.MouseEvent('mouseout', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(tray.getAttribute('data-open')).toBe('false');

    // 双击锁定展开，移开鼠标不收回
    await act(async () => {
      capsule.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
      wrap.dispatchEvent(new win.MouseEvent('mouseout', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(tray.getAttribute('data-open')).toBe('true');

    // Escape 收起
    await act(async () => {
      win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(tray.getAttribute('data-open')).toBe('false');

    // 再次双击锁定 -> 点击外部区域收起
    await act(async () => {
      capsule.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
    });
    expect(tray.getAttribute('data-open')).toBe('true');
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointerdown', { bubbles: true }));
    });
    expect(tray.getAttribute('data-open')).toBe('false');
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
    expect(exceedsDragThreshold(0, 0, 3, 4)).toBe(false);
    expect(exceedsDragThreshold(0, 0, 5.9, 0)).toBe(false);
    expect(exceedsDragThreshold(0, 0, 6, 0)).toBe(true);
    expect(exceedsDragThreshold(0, 0, 4, 5)).toBe(true);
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

  it('420ms 悬停预览按拖入源实际层数累加圆点数，Esc 优先取消活动拖拽，并在组合退回单层后清理锁定状态', async () => {
    vi.useFakeTimers();
    const threeLayerView = view((d) => {
      d.sampleFiles = {
        'normal-hitnormal2': {
          kind: 'composite',
          layers: [
            { kind: 'embedded', filename: 'a.wav' },
            { kind: 'embedded', filename: 'b.wav' },
            { kind: 'default', bank: 'normal', name: 'hitnormal' },
          ],
        },
        'soft-hitclap2': {
          kind: 'composite',
          layers: [
            { kind: 'embedded', filename: 'c.wav' },
            { kind: 'embedded', filename: 'd.wav' },
          ],
        },
      };
    });

    const onTransferSample = vi.fn();
    const { win, doc, container, rerender } = await mountPanel(
      props({ view: threeLayerView, onTransferSample }),
    );

    const softCell = container.querySelector('[data-testid="bs-cell-2-soft-hitclap"]') as HTMLElement;
    const normalCell = container.querySelector('[data-testid="bs-cell-2-normal-hitnormal"]') as HTMLElement;
    doc.elementsFromPoint = () => [softCell];

    // 1. 悬停满 420ms：3 层组合拖拽到 2 层组合上，预览点位按 3+2=5 计算
    await act(async () => {
      normalCell.dispatchEvent(makePointerEvent(win, 'pointerdown', { clientX: 0, clientY: 0 }));
    });
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 20, clientY: 0 }));
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(softCell.querySelectorAll('.hsb-bs-dot')).toHaveLength(5);
    await act(async () => {
      win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 20, clientY: 0 }));
    });

    // 2. 双击锁定组合后，在组合内部启动拖拽并按 Escape：先取消拖拽，锁定面板保持展开
    await act(async () => {
      softCell.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
    });
    expect(softCell.getAttribute('aria-expanded')).toBe('true');

    doc.elementsFromPoint = () => [normalCell];
    await act(async () => {
      softCell.dispatchEvent(makePointerEvent(win, 'pointerdown', { clientX: 0, clientY: 0 }));
    });
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointermove', { clientX: 20, clientY: 0 }));
    });
    await act(async () => {
      win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => {
      win.dispatchEvent(makePointerEvent(win, 'pointerup', { clientX: 20, clientY: 0 }));
    });
    expect(onTransferSample).not.toHaveBeenCalled();
    expect(softCell.getAttribute('aria-expanded')).toBe('true');

    const unwrappedView = view((d) => {
      d.sampleFiles = {
        'normal-hitnormal2': threeLayerView.groups[0].cells.find((c) => c.key === 'normal-hitnormal2')!.source!,
        'soft-hitclap2': { kind: 'embedded', filename: 'c.wav' },
      };
    });
    await rerender(props({ view: unwrappedView, onTransferSample }));
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    const recomposedView = view((d) => {
      d.sampleFiles = threeLayerView.groups[0].cells.reduce<Record<string, NonNullable<typeof d.sampleFiles[string]>>>(
        (acc, c) => (c.key && c.source ? { ...acc, [c.key]: c.source } : acc),
        {},
      );
    });
    await rerender(props({ view: recomposedView, onTransferSample }));
    expect(container.querySelector('[data-testid="bs-cell-2-soft-hitclap"]')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('3×7 格子与组合展开单层行不渲染原生 title 悬浮文（保留 aria-label）', () => {
    const v = view((d) => {
      d.sampleFiles = {
        'normal-hitnormal': {
          kind: 'composite',
          layers: [
            { kind: 'embedded', filename: 'a.wav' },
            { kind: 'default', bank: 'soft', name: 'hitnormal' },
          ],
        },
        'soft-hitclap': { kind: 'embedded', filename: 'clap.wav' },
      };
    });
    const el = BeatmapSamplesPanelView({
      ...props({ view: v }),
      drag: dragState({ hoveredCompositeKey: 'normal-hitnormal' }),
    });

    for (const id of ['bs-cell-1-normal-hitnormal', 'bs-cell-1-soft-hitclap', 'bs-cell-1-drum-hitfinish']) {
      const cell = byId(el, id)!;
      const p = cell.props as Record<string, unknown>;
      expect(p.title).toBeUndefined();
      expect(typeof p['aria-label']).toBe('string');
    }
    for (const layerIdx of [0, 1]) {
      const layer = byId(el, `bs-composite-layer-normal-hitnormal-${layerIdx}`)!;
      const p = layer.props as Record<string, unknown>;
      expect(p.title).toBeUndefined();
      expect(typeof p['aria-label']).toBe('string');
    }
  });

  it('computeCompositeTrayPosition 会避让屏幕左右与上下边界并在底边不足时向上翻折', () => {
    const vp = { width: 1000, height: 700 };
    const tray = { width: 220, height: 120 };

    // 靠右侧底边：向右溢出且下方不足 -> 左收至 1000-220-8=772，并向上翻折到 trigger.top-4-120
    expect(
      computeCompositeTrayPosition({ left: 930, right: 980, top: 640, bottom: 660, width: 50 }, tray, vp),
    ).toEqual({ left: 772, top: 516, placement: 'top' });

    // 靠左侧顶边：向左溢出 -> 左夹紧到 margin=8，下方充足保持向下展开
    expect(
      computeCompositeTrayPosition({ left: 2, right: 42, top: 20, bottom: 40, width: 40 }, tray, vp),
    ).toEqual({ left: 8, top: 44, placement: 'bottom' });
  });

  it('组合浮层展开时按触发格位置与视口尺寸计算避让屏幕边界的 fixed 坐标', async () => {
    const v = view((d) => {
      d.sampleFiles = {
        'drum-hitnormal': {
          kind: 'composite',
          layers: [
            { kind: 'embedded', filename: 'a.wav' },
            { kind: 'embedded', filename: 'b.wav' },
          ],
        },
      };
    });
    const { win, doc } = await mountPanel(props({ view: v }));
    win.innerWidth = 900;
    win.innerHeight = 600;

    const trigger = doc.querySelector('[data-testid="bs-cell-1-drum-hitnormal"]') as HTMLElement;
    const tray = doc.querySelector('[data-testid="bs-composite-tray-drum-hitnormal"]') as HTMLElement;
    const body = tray.querySelector('.hsb-bs-tray-body') as HTMLElement;
    const wrap = doc.querySelector('[data-bs-composite-wrap="drum-hitnormal"]') as HTMLElement;

    trigger.getBoundingClientRect = () =>
      ({ left: 830, right: 885, top: 540, bottom: 560, width: 55, height: 20, x: 830, y: 540, toJSON() {} }) as DOMRect;
    body.getBoundingClientRect = () =>
      ({ left: 0, right: 218, top: 0, bottom: 118, width: 218, height: 118, x: 0, y: 0, toJSON() {} }) as DOMRect;

    await act(async () => {
      wrap.dispatchEvent(new win.MouseEvent('mouseover', { bubbles: true }));
    });

    const anchor = tray.parentElement as HTMLElement;
    expect(anchor.className).toContain('hsb-bs-tray-anchor--fixed');
    expect(anchor.className).toContain('hsb-bs-tray-anchor--top');
    expect(tray.getAttribute('data-placement')).toBe('top');
    expect(anchor.style.left).toBe('672px');
    expect(anchor.style.top).toBe('416px');
  });

  it('computeDragPillPosition 默认跟在光标右下方，靠右/靠底时自动向左/上方翻转并夹紧', () => {
    const size = { width: 160, height: 28 };
    const vp = { width: 1000, height: 700 };

    expect(computeDragPillPosition({ x: 100, y: 200 }, size, vp)).toEqual({
      left: 112,
      top: 212,
      flippedX: false,
      flippedY: false,
    });

    // 靠右边缘：x + 12 + 160 + 8 = 1080 > 1000 -> 向左翻转
    expect(computeDragPillPosition({ x: 900, y: 200 }, size, vp)).toEqual({
      left: 728,
      top: 212,
      flippedX: true,
      flippedY: false,
    });

    // 靠底边缘：y + 12 + 28 + 8 = 728 > 700 -> 向上翻转
    expect(computeDragPillPosition({ x: 100, y: 680 }, size, vp)).toEqual({
      left: 112,
      top: 640,
      flippedX: false,
      flippedY: true,
    });

    // 极窄/极矮视口夹紧到 [margin, viewport - size - margin]
    expect(computeDragPillPosition({ x: 50, y: 10 }, { width: 200, height: 40 }, { width: 220, height: 60 })).toEqual({
      left: 8,
      top: 8,
      flippedX: true,
      flippedY: true,
    });

    // 无视口尺寸时退回默认偏移
    expect(computeDragPillPosition({ x: 100, y: 200 }, size, { width: 0, height: 0 })).toEqual({
      left: 112,
      top: 212,
      flippedX: false,
      flippedY: false,
    });
  });

  it('拖拽悬浮胶囊强制单行不挤压，并在靠近视口右/下边缘时翻转坐标', () => {
    const v = view((d) => {
      d.sampleFiles = { 'normal-hitnormal': { kind: 'embedded', filename: 'normal-hitnormal.wav' } };
    });

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { innerWidth: 1000, innerHeight: 700 };
    try {
      const dragEl = BeatmapSamplesPanelView({
        ...props({ view: v }),
        drag: dragState({
          draggingKey: 'normal-hitnormal',
          altCopy: true,
          pointerPos: { x: 940, y: 685 },
          dragPillSize: { width: 170, height: 28 },
        }),
      });

      const pill = byId(dragEl, 'bs-drag-pill')!;
      const pillProps = pill.props as { className: string; style: { left: number; top: number }; children: ReactElement[] };
      expect(pillProps.className).toContain('w-max');
      expect(pillProps.className).toContain('whitespace-nowrap');
      expect(pillProps.style).toEqual({ left: 758, top: 645 });

      const [titleSpan, badgeSpan] = pillProps.children;
      expect((titleSpan.props as { className: string }).className).toContain('min-w-0');
      expect((titleSpan.props as { className: string }).className).toContain('truncate');
      expect((badgeSpan.props as { className: string }).className).toContain('shrink-0');
      expect((badgeSpan.props as { className: string }).className).toContain('whitespace-nowrap');
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
