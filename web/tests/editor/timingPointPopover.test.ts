// TimingPointPopover 结构测试（2026-10-08 自定义音效重做 阶段 5；受控纯函数组件，直接调用走
// ReactElement 树）：标题（红 / 绿线、时间、BPM / SV）、音效组 / 序号 / 音量回调、音量拖动事务
// 边界回调；2026-10-08 改点击弹出：× / Esc 关闭（onClose）、箭头对准线（placeTimingPopover）。

import { describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import type { TimingPointRow } from '@/editor/beatmap/types';
import { TimingPointPopover, type TimingPointPopoverProps } from '@/editor/TimingPointPopover';
import { createTimingAnchorStore, placeTimingPopover, POPOVER_W } from '@/editor/timingPopoverPlacement';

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
type AnyProps = Record<string, (...a: unknown[]) => void> & { className: string; value: unknown; checked: boolean };
const p = (el: ReactElement | undefined) => el!.props as AnyProps;

const green: TimingPointRow = { time: 61234, beatLength: -80, meter: 4, sampleSet: 'soft', sampleIndex: 2, volume: 70, uninherited: false, effects: 0 };

function props(overrides: Partial<TimingPointPopoverProps> = {}): TimingPointPopoverProps {
  return {
    row: green,
    position: { left: 100, top: 50, arrowX: 18, arrowVisible: true },
    svText: '1.25×',
    usedIndices: [1, 2, 3],
    onChange: () => {},
    onVolumeBegin: () => {},
    onVolumeEnd: () => {},
    onClose: () => {},
    mark: { checked: false, role: null, count: 0 },
    onMark: () => {},
    onClearMarks: () => {},
    ...overrides,
  };
}

describe('TimingPointPopover', () => {
  it('标题：绿线 + 时间 + SV；红线显示 BPM', () => {
    expect(allText(byId(TimingPointPopover(props()), 'tp-title'))).toMatch(/绿线.*01:01\.234.*1\.25×/);
    const red = TimingPointPopover(props({ row: { ...green, uninherited: true, beatLength: 400 }, svText: '' }));
    expect(allText(byId(red, 'tp-title'))).toMatch(/红线.*150 BPM/);
  });

  it('音效组：当前高亮；点击 onChange({ sampleSet })', () => {
    const onChange = vi.fn();
    const el = TimingPointPopover(props({ onChange }));
    const picker = flatten(el).find(node => 'testIdPrefix' in (node.props as object))!;
    const bank = picker.props as { value: string; onValueChange: (value: string) => void };
    expect(bank.value).toBe('soft');
    bank.onValueChange('drum');
    expect(onChange).toHaveBeenCalledWith({ sampleSet: 'drum' });
  });

  it('序号：输入（≥0）、快捷项（0 = 默认 + 已用序号）', () => {
    const onChange = vi.fn();
    const el = TimingPointPopover(props({ onChange }));
    expect(p(byId(el, 'tp-index')).value).toBe(2);
    // 2026-10-11：序号框改为提交式（失焦 / 回车提交，见 CommitNumberInput）
    p(byId(el, 'tp-index')).onCommit(4);
    expect(onChange).toHaveBeenCalledWith({ sampleIndex: 4 });
    p(byId(el, 'tp-index')).onCommit(-3);
    expect(onChange).toHaveBeenCalledWith({ sampleIndex: 0 });
    p(byId(el, 'tp-index-chip-0')).onClick();
    expect(onChange).toHaveBeenCalledWith({ sampleIndex: 0 });
    p(byId(el, 'tp-index-chip-3')).onClick();
    expect(onChange).toHaveBeenCalledWith({ sampleIndex: 3 });
  });

  it('音量：滑条值 / 改动回调（5–100）；拖动开始结束回调（调用方折叠为一步撤销）', () => {
    const onChange = vi.fn();
    const onVolumeBegin = vi.fn();
    const onVolumeEnd = vi.fn();
    const el = TimingPointPopover(props({ onChange, onVolumeBegin, onVolumeEnd }));
    const range = p(byId(el, 'tp-volume'));
    expect(range.value).toBe(70);
    range.onPointerDown();
    range.onValueChange(55);
    range.onPointerUp();
    expect(onVolumeBegin).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith({ volume: 55 });
    expect(onVolumeEnd).toHaveBeenCalled();
    expect(allText(byId(el, 'tp-volume-text'))).toContain('70');
  });

  it('绿线滑条 SV：仅绿线显示；支持滑条拖动事务、精确输入与重置 1.0×', () => {
    const onChange = vi.fn();
    const onVolumeBegin = vi.fn();
    const onVolumeEnd = vi.fn();
    const greenEl = TimingPointPopover(props({ onChange, onVolumeBegin, onVolumeEnd }));
    const svSlider = p(byId(greenEl, 'tp-sv'));
    expect(svSlider.value).toBeCloseTo(1.25, 4);
    svSlider.onPointerDown();
    svSlider.onValueChange(2);
    svSlider.onPointerUp();
    expect(onVolumeBegin).toHaveBeenCalledWith('修改滑条速度');
    expect(onChange).toHaveBeenCalledWith({ beatLength: -50 });
    expect(onVolumeEnd).toHaveBeenCalled();

    p(byId(greenEl, 'tp-sv-input')).onCommit(0.5);
    expect(onChange).toHaveBeenCalledWith({ beatLength: -200 });

    p(byId(greenEl, 'tp-sv-reset')).onClick();
    expect(onChange).toHaveBeenCalledWith({ beatLength: -100 });

    const redEl = TimingPointPopover(props({ row: { ...green, uninherited: true, beatLength: 400 }, svText: '' }));
    expect(byId(redEl, 'tp-sv')).toBeUndefined();
  });

  it('A26: 滚轮调 SV 与音量接入 onWheelBegin / onWheelEnd 折叠为单次撤销批处理', () => {
    const onVolumeBegin = vi.fn();
    const onVolumeEnd = vi.fn();
    const greenEl = TimingPointPopover(props({ onVolumeBegin, onVolumeEnd }));
    const svSlider = p(byId(greenEl, 'tp-sv'));
    expect(typeof svSlider.onWheelBegin).toBe('function');
    expect(typeof svSlider.onWheelEnd).toBe('function');
    svSlider.onWheelBegin();
    svSlider.onWheelEnd();
    expect(onVolumeBegin).toHaveBeenCalledWith('修改滑条速度');
    expect(onVolumeEnd).toHaveBeenCalledTimes(1);

    const volSlider = p(byId(greenEl, 'tp-volume'));
    expect(typeof volSlider.onWheelBegin).toBe('function');
    expect(typeof volSlider.onWheelEnd).toBe('function');
    volSlider.onWheelBegin();
    volSlider.onWheelEnd();
    expect(onVolumeBegin).toHaveBeenCalledWith('修改音量');
    expect(onVolumeEnd).toHaveBeenCalledTimes(2);
  });

  it('关闭：× 按钮 / 浮窗内按 Esc → onClose（点击外面由调用方处理）', () => {
    const onClose = vi.fn();
    const el = TimingPointPopover(props({ onClose }));
    p(byId(el, 'tp-close')).onClick();
    expect(onClose).toHaveBeenCalledTimes(1);
    const stop = vi.fn();
    p(byId(el, 'timing-popover')).onKeyDown({ key: 'Escape', stopPropagation: stop, preventDefault: () => {} });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalled(); // 不再冒泡成全局「取消 / 清除选择」
    p(byId(el, 'timing-popover')).onKeyDown({ key: 'a', stopPropagation: () => {}, preventDefault: () => {} });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('红线浮窗即使收到标记状态也不显示标记栏或勾选框', () => {
    const redEl = TimingPointPopover(props({
      row: { ...green, uninherited: true, beatLength: 400 }, svText: '',
      mark: { checked: true, role: 'start', count: 1 },
    }));
    expect(byId(redEl, 'tp-mark-row')).toBeUndefined();
    expect(byId(redEl, 'tp-mark')).toBeUndefined();
  });

  it('绿线标记：勾选框反映状态，勾 / 取消 → onMark(true / false)；起点 / 终点角色写在旁边', () => {
    const onMark = vi.fn();
    const el = TimingPointPopover(props({ onMark }));
    expect(byId(el, 'tp-mark-row')).toBeDefined();
    expect(p(byId(el, 'tp-mark')).checked).toBe(false);
    p(byId(el, 'tp-mark')).onChange({ target: { checked: true } });
    expect(onMark).toHaveBeenCalledWith(true);
    expect(allText(byId(el, 'tp-mark-row'))).not.toMatch(/起点|终点/);
    const start = TimingPointPopover(props({ onMark, mark: { checked: true, role: 'start', count: 1 } }));
    expect(p(byId(start, 'tp-mark')).checked).toBe(true);
    expect(allText(byId(start, 'tp-mark-row'))).toContain('起点');
    p(byId(start, 'tp-mark')).onChange({ target: { checked: false } });
    expect(onMark).toHaveBeenCalledWith(false);
    expect(allText(byId(TimingPointPopover(props({ mark: { checked: false, role: 'end', count: 1 } })), 'tp-mark-row'))).toContain('终点');
  });

  it('标记：有标记时显示条数和「全部取消」（→ onClearMarks）；没有标记时不显示', () => {
    expect(byId(TimingPointPopover(props()), 'tp-mark-clear')).toBeUndefined();
    const onClearMarks = vi.fn();
    const el = TimingPointPopover(props({ onClearMarks, mark: { checked: true, role: null, count: 12 } }));
    expect(allText(byId(el, 'tp-mark-count'))).toContain('12');
    p(byId(el, 'tp-mark-clear')).onClick();
    expect(onClearMarks).toHaveBeenCalled();
  });

  it('箭头：位置来自 position.arrowX；线滚出可见范围 → 箭头隐藏', () => {
    const shown = p(byId(TimingPointPopover(props()), 'tp-arrow'));
    expect((shown as unknown as { style: Record<string, unknown> }).style.left).toBe(18);
    const hidden = TimingPointPopover(props({ position: { left: 100, top: 50, arrowX: 18, arrowVisible: false } }));
    expect(byId(hidden, 'tp-arrow')).toBeUndefined();
  });
});

describe('placeTimingPopover', () => {
  const bounds = { minX: 0, maxX: 1200, viewW: 1280 };
  it('常规：箭头离浮窗左缘固定偏移，正对线', () => {
    const r = placeTimingPopover(500, bounds);
    expect(r.left + r.arrowX).toBe(500);
    expect(r.arrowVisible).toBe(true);
  });
  it('靠视口两侧：浮窗夹在视口内（留 8px），箭头仍正对线', () => {
    const l = placeTimingPopover(4, bounds);
    expect(l.left).toBe(8);
    const r = placeTimingPopover(1250, { ...bounds, maxX: 1280 });
    expect(r.left + POPOVER_W).toBeLessThanOrEqual(1280 - 8);
    expect(r.left + r.arrowX).toBe(1250);
    expect(r.arrowVisible).toBe(true);
  });
  it('线滚出时间轴可见范围 → 箭头隐藏、浮窗停在边上', () => {
    const r = placeTimingPopover(-300, bounds);
    expect(r.arrowVisible).toBe(false);
    expect(r.left).toBe(8);
    expect(placeTimingPopover(1500, bounds).arrowVisible).toBe(false);
  });
});

describe('createTimingAnchorStore', () => {
  it('变化 ≥ 0.5px 才通知（时间轴每帧上报）；置空通知', () => {
    const s = createTimingAnchorStore();
    const l = vi.fn();
    s.subscribe(l);
    s.set({ x: 100, top: 40, minX: 0, maxX: 800 });
    s.set({ x: 100.2, top: 40, minX: 0, maxX: 800 });
    expect(l).toHaveBeenCalledTimes(1);
    s.set({ x: 101, top: 40, minX: 0, maxX: 800 });
    expect(l).toHaveBeenCalledTimes(2);
    expect(s.get()?.x).toBe(101);
    s.set(null);
    s.set(null);
    expect(l).toHaveBeenCalledTimes(3);
  });
});
