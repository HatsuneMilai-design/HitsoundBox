import { describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { TimingPointPopover, type TimingPointPopoverProps } from '@/editor/TimingPointPopover';
import type { TimingPointRow } from '@/editor/beatmap/types';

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

const byId = (root: ReactElement, id: string) =>
  flatten(root).find((e) => (e.props as Record<string, unknown>)['data-testid'] === id);

const greenRow: TimingPointRow = {
  time: 61234,
  beatLength: -80,
  meter: 4,
  sampleSet: 'soft',
  sampleIndex: 2,
  volume: 70,
  uninherited: false,
  effects: 0,
};

function popoverProps(overrides: Partial<TimingPointPopoverProps> = {}): TimingPointPopoverProps {
  return {
    row: greenRow,
    position: { left: 100, top: 50, arrowX: 18, arrowVisible: true },
    svText: '1.25×',
    usedIndices: [1, 2, 3],
    onChange: vi.fn(),
    onVolumeBegin: vi.fn(),
    onVolumeEnd: vi.fn(),
    onClose: vi.fn(),
    mark: { checked: false, role: null, count: 0 },
    onMark: vi.fn(),
    onClearMarks: vi.fn(),
    ...overrides,
  };
}

describe('R-P2-1 (A26): Desktop TimingPointPopover 滑条使用 onValueChange + wheelStep', () => {
  it('音量与 SV 滑条均接入 onValueChange（不再走旧 onChange）并保留滚轮撤销批处理', () => {
    const onChange = vi.fn();
    const onVolumeBegin = vi.fn();
    const onVolumeEnd = vi.fn();

    const tree = TimingPointPopover(popoverProps({ onChange, onVolumeBegin, onVolumeEnd }));
    const volProps = byId(tree, 'tp-volume')!.props as Record<string, unknown>;
    const svProps = byId(tree, 'tp-sv')!.props as Record<string, unknown>;

    expect(volProps.wheelStep).toBe(5);
    expect(typeof volProps.onValueChange).toBe('function');
    expect(volProps.onChange).toBeUndefined();
    expect(typeof volProps.onWheelBegin).toBe('function');
    expect(typeof volProps.onWheelEnd).toBe('function');

    (volProps.onWheelBegin as () => void)();
    (volProps.onValueChange as (v: number) => void)(75);
    (volProps.onWheelEnd as () => void)();
    expect(onVolumeBegin).toHaveBeenCalledWith('修改音量');
    expect(onChange).toHaveBeenCalledWith({ volume: 75 });
    expect(onVolumeEnd).toHaveBeenCalledTimes(1);

    // 边界夹紧 5–100
    (volProps.onValueChange as (v: number) => void)(2);
    expect(onChange).toHaveBeenCalledWith({ volume: 5 });
    (volProps.onValueChange as (v: number) => void)(120);
    expect(onChange).toHaveBeenCalledWith({ volume: 100 });

    expect(svProps.wheelStep).toBe(0.05);
    expect(typeof svProps.onValueChange).toBe('function');
    expect(svProps.onChange).toBeUndefined();
    (svProps.onWheelBegin as () => void)();
    (svProps.onValueChange as (v: number) => void)(2);
    (svProps.onWheelEnd as () => void)();
    expect(onVolumeBegin).toHaveBeenCalledWith('修改滑条速度');
    expect(onChange).toHaveBeenCalledWith({ beatLength: -50 });
    expect(onVolumeEnd).toHaveBeenCalledTimes(2);
  });
});
