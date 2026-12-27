import { createRequire } from 'node:module';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { TimingPointsPanel } from '@/editor/TimingPointsPanel';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import { sliderVelocityAt } from '@/editor/objects/hitObject';
import { generateGridTicks, snapTimeWithinSegment } from '@/editor/timeline/grid';
import { timingMarkerLabels } from '@/editor/timeline/timingMarkers';
import { buildRedLineSyncPlan, pullBackFirstRedLineTime } from '@/editor/timing/timingPanelModel';

const red = { time: 0, beatLength: 500, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0,
  volume: 70, uninherited: true, effects: 0 };
it.each([0, -1, NaN, Infinity, Number.MIN_VALUE])('keeps malformed red beatLength %s out of timing math', beatLength => {
  const row = { ...red, beatLength };
  const cp = new ControlPoints([row]);
  const effective = cp.timingPointAt(123).beatLength;
  expect(Number.isFinite(effective) && effective > 0).toBe(true);
  expect(Number.isFinite(cp.snapTime(123, 4))).toBe(true);
  const velocity = sliderVelocityAt(123, 1.4, cp);
  expect(Number.isFinite(velocity) && velocity > 0).toBe(true);
  expect(Number(timingMarkerLabels(row).short)).toBeGreaterThan(0);
  expect(Number.isFinite(Number(timingMarkerLabels(row).short))).toBe(true);
  expect(Number.isFinite(snapTimeWithinSegment(123, row, 4))).toBe(true);
  expect(generateGridTicks(0, 1000, [row], 4)).toEqual([]);
  expect(cp.rows[0].beatLength).toBe(beatLength);
  expect(pullBackFirstRedLineTime(100.4, beatLength, 10)).toBe(100);
  const green = { ...red, time: 10, uninherited: false, beatLength: -100 };
  const plan = buildRedLineSyncPlan([red, green, { ...red, time: 500 }],
    [{ id: 'c', kind: 'circle', time: 20 }], red, { ...row, time: 100.4 }, NaN);
  const tiny = beatLength === Number.MIN_VALUE;
  expect(plan).toEqual({
    scope: { startTime: -Infinity, endTime: 500 }, linkedGreenCount: 1, linkedObjectCount: 1,
    adjustedRedTime: tiny ? 100 : 0, redPulledBack: false, divisor: 4, deltaMs: 0,
    hasBoundaryCrossing: !tiny, crossedCount: tiny ? 0 : 1, greenUpdates: [], objectChanges: [],
  });
});

it('rejects unusable snap steps and non-finite offsets', () => {
  const cp = new ControlPoints([red]);
  for (const div of [0, Infinity, NaN]) {
    expect(cp.snapTime(321, div)).toBe(321);
    expect(snapTimeWithinSegment(321, red, div)).toBe(321);
  }
  for (const time of [NaN, Infinity, -Infinity]) {
    expect(pullBackFirstRedLineTime(time, 500, 0)).toBe(0);
    expect(pullBackFirstRedLineTime(100.6, 500, time)).toBe(101);
    expect(buildRedLineSyncPlan([red], [], red, { ...red, time })).toMatchObject({
      hasBoundaryCrossing: true, crossedCount: 1, adjustedRedTime: 0, deltaMs: 0,
      redPulledBack: false, greenUpdates: [], objectChanges: [],
    });
  }
  expect(generateGridTicks(100, 100, [{ ...red, time: NaN }], 4)).toEqual([]);
});

const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('', { pretendToBeVisual: true });
beforeAll(() => {
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    vi.stubGlobal(name, dom.window[name]);
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterAll(async () => {
  await new Promise(resolve => setImmediate(resolve));
  dom.window.close();
  vi.unstubAllGlobals();
});

function panel() {
  const div = document.createElement('div');
  const root = createRoot(div);
  const mutate = vi.fn(), seek = vi.fn();
  let time = 0;
  const rows = [red, { ...red, time: 100, uninherited: false, beatLength: -100 }, { ...red, time: 100, beatLength: 250 }];
  const render = () => act(() => root.render(createElement(TimingPointsPanel, {
    rows, visible: true, readOnly: true, usedIndices: [2], previewTime: 100, getCurrentTimeMs: () => time,
    onSeekToTime: seek, onAddTiming: mutate, onRemoveTimings: mutate, onUpdateTimings: mutate,
    onDragBegin: mutate, onDragEnd: mutate, onSetPreviewTime: mutate,
  })));
  render();
  const byId = (id: string) => div.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]')!;
  return { div, rows, byId, render, mutate, seek, advance: () => { time = 100; }, dispose: () => act(() => root.unmount()) };
}

it('locks single, batch, add and preview edits while keeping selection and seek usable', () => {
  const { div, byId, mutate, seek, dispose } = panel();
  const check = () => {
    const actions = div.querySelectorAll<HTMLButtonElement>(
      '[data-testid="tp-panel-detail"] button:not([data-testid="tp-detail-jump"]), [data-testid="tp-panel-detail"] input');
    expect(actions.length).toBeGreaterThan(5);
    expect([...actions].filter(action => !action.matches(':disabled') && action.getAttribute('aria-disabled') !== 'true')
      .map(action => action.dataset.testid ?? action.outerHTML.slice(0, 65))).toEqual([]);
  };
  try {
    for (const id of ['tp-panel-add-red', 'tp-panel-add-green', 'tp-preview-set', 'tp-preview-clear']) {
      act(() => byId(id).click());
      expect(byId(id).disabled).toBe(true);
    }
    act(() => byId('tp-panel-row-r:0#1').click());
    act(() => byId('tp-detail-jump').click());
    act(() => byId('tp-preview-jump').click());
    expect(seek).toHaveBeenCalledTimes(2);
    check();
    act(() => byId('tp-panel-row-g:100#1').click());
    check();
    act(() => byId('timing-points-panel').dispatchEvent(new dom.window.KeyboardEvent('keydown',
      { key: 'a', ctrlKey: true, bubbles: true })));
    expect(byId('tp-panel-delete').disabled).toBe(true);
    check();
    expect(mutate).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it('tracks simultaneous red and green highlights without rebuilding rows on each poll', () => {
  let poll: () => void;
  const timer = vi.spyOn(window, 'setInterval').mockImplementation((fn, ms) => {
    if (ms === 120) poll = fn as () => void;
    return 1 as unknown as ReturnType<typeof window.setInterval>;
  });
  const { rows, render, byId, advance, dispose } = panel();
  const iterate = vi.spyOn(rows, Symbol.iterator);
  try {
    render();
    advance();
    act(() => { poll(); poll(); });
    expect(byId('tp-panel-row-r:100#1').textContent).toContain('生效');
    expect(byId('tp-panel-row-g:100#1').textContent).toContain('生效');
    expect(byId('tp-panel-row-r:0#1').textContent).not.toContain('生效');
    expect(iterate).not.toHaveBeenCalled();
  } finally { iterate.mockRestore(); dispose(); timer.mockRestore(); }
});
