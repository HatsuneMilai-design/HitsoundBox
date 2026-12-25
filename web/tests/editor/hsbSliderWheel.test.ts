// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HsbSlider } from '@/components/ui';
import { TimingPointPopover, type TimingPointPopoverProps } from '@/editor/TimingPointPopover';
import type { TimingPointRow } from '@/editor/beatmap/types';

let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

describe('R-P2-1 (A26): HsbSlider & TimingPointPopover 滚轮调节回归测试', () => {
  it('HsbSlider 使用 onValueChange 时，真实 WheelEvent 触发步进并走 onWheelBegin / onWheelEnd', async () => {
    vi.useFakeTimers();
    const onValueChange = vi.fn();
    const onWheelBegin = vi.fn();
    const onWheelEnd = vi.fn();

    await act(async () => {
      root.render(
        h(HsbSlider, {
          min: 5,
          max: 100,
          step: 1,
          wheelStep: 5,
          value: 70,
          'data-testid': 'slider-value-change',
          onValueChange,
          onWheelBegin,
          onWheelEnd,
        }),
      );
    });

    const input = document.querySelector<HTMLInputElement>('[data-testid="slider-value-change"]')!;
    expect(input).toBeTruthy();

    const ev = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    await act(async () => {
      input.dispatchEvent(ev);
    });

    expect(ev.defaultPrevented).toBe(true);
    expect(onWheelBegin).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith(75);
    expect(onWheelEnd).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(onWheelEnd).toHaveBeenCalledTimes(1);
  });

  it('HsbSlider 仅传入 onChange 回退回调时，真实 WheelEvent 不抛 Illegal invocation 并传递正确的 value / valueAsNumber', async () => {
    const observed: Array<{ value: string; valueAsNumber: number; currentValue: string; currentNumber: number }> = [];
    const onChange = vi.fn((e: React.ChangeEvent<HTMLInputElement>) => {
      observed.push({
        value: e.target.value,
        valueAsNumber: e.target.valueAsNumber,
        currentValue: e.currentTarget.value,
        currentNumber: e.currentTarget.valueAsNumber,
      });
    });

    await act(async () => {
      root.render(
        h(HsbSlider, {
          min: 5,
          max: 100,
          step: 1,
          wheelStep: 5,
          value: 70,
          name: 'vol',
          'data-testid': 'slider-onchange-fallback',
          onChange,
        }),
      );
    });

    const input = document.querySelector<HTMLInputElement>('[data-testid="slider-onchange-fallback"]')!;
    const ev = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    let uncaught: unknown = null;
    const onError = (errEv: ErrorEvent) => {
      uncaught = errEv.error ?? errEv.message;
      errEv.preventDefault();
    };
    window.addEventListener('error', onError);
    try {
      await act(async () => {
        input.dispatchEvent(ev);
      });
    } finally {
      window.removeEventListener('error', onError);
    }

    expect(uncaught).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(observed).toEqual([
      { value: '75', valueAsNumber: 75, currentValue: '75', currentNumber: 75 },
    ]);
  });

  it('TimingPointPopover 音量滑条与 SV 滑条在真实 WheelEvent 下正确触发 onChange 与撤销批处理回调', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const onVolumeBegin = vi.fn();
    const onVolumeEnd = vi.fn();

    await act(async () => {
      root.render(h(TimingPointPopover, popoverProps({ onChange, onVolumeBegin, onVolumeEnd })));
    });

    const volInput = document.querySelector<HTMLInputElement>('[data-testid="tp-volume"]')!;
    expect(volInput).toBeTruthy();

    await act(async () => {
      volInput.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    });
    expect(onVolumeBegin).toHaveBeenCalledWith('修改音量');
    expect(onChange).toHaveBeenCalledWith({ volume: 75 });

    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(onVolumeEnd).toHaveBeenCalledTimes(1);

    const svInput = document.querySelector<HTMLInputElement>('[data-testid="tp-sv"]')!;
    expect(svInput).toBeTruthy();
    await act(async () => {
      svInput.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    });
    expect(onVolumeBegin).toHaveBeenCalledWith('修改滑条速度');
    expect(onChange).toHaveBeenCalledWith({ beatLength: expect.closeTo(-100 / 1.3, 4) });
  });
});
