import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  OFFSCREEN_HIGHLIGHT_ALPHA,
  OFFSCREEN_HIGHLIGHT_RGB,
  OFFSCREEN_MAX_X,
  OFFSCREEN_MAX_Y,
  OFFSCREEN_MIN_X,
  OFFSCREEN_MIN_Y,
  collectOffscreenObjectIds,
  collectOffscreenObjects,
  formatOffscreenTimestamp,
  isDerivedObjectOffscreen,
  isPointOffscreen,
  isPolylineOffscreen,
  pickNextOffscreenObject,
} from '../../src/editor/playfield/offscreenHighlight';
import { OffscreenWarningPopup } from '../../src/editor/OffscreenWarningPopup';
import { circleRadius, circleScale } from '../../src/editor/core/difficulty';
import { stackOffset } from '../../src/editor/core/stacking';
import { computeSliderPath } from '../../src/editor/objects/sliderPath';
import { EditorBeatmap } from '../../src/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject } from '../../src/editor/beatmap/types';
import { EditorDerivedState } from '../../src/editor/playfield/derivedState';
import { drawDerivedObject } from '../../src/editor/playfield/objectRenderer';
import { SliderBodyCache } from '../../src/editor/playfield/sliderBody';

const DEFAULT_HS = { whistle: false, finish: false, clap: false };
const DEFAULT_SAMPLE = { normalSet: 'normal' as const, additionSet: 'normal' as const, index: 0, volume: 0, filename: '' };

function makeCircle(id: string, x: number, y: number, time = 3000): HitObject {
  return { id, kind: 'circle', x, y, time, newCombo: false, comboOffset: 0, hitSound: DEFAULT_HS, hitSample: DEFAULT_SAMPLE };
}

function makeSlider(
  id: string,
  curvePoints: { x: number; y: number; type?: 'L' | 'B' | 'P' | 'C' }[],
  pixelLength: number | null = null,
  time = 3000,
  spanCount = 1,
): HitObject {
  return {
    id,
    kind: 'slider',
    x: curvePoints[0].x,
    y: curvePoints[0].y,
    time,
    newCombo: false,
    comboOffset: 0,
    hitSound: DEFAULT_HS,
    hitSample: DEFAULT_SAMPLE,
    curvePoints,
    spanCount,
    pixelLength,
    edgeSounds: Array.from({ length: spanCount + 1 }, () => ({ ...DEFAULT_HS })),
    edgeSets: Array.from({ length: spanCount + 1 }, () => ({ normalSet: 'normal' as const, additionSet: 'normal' as const })),
  };
}

function makeSpinner(id: string, time = 3000, endTime = 4000): HitObject {
  return { id, kind: 'spinner', x: 256, y: 192, time, endTime, newCombo: false, comboOffset: 0, hitSound: DEFAULT_HS, hitSample: DEFAULT_SAMPLE };
}

function deriveObjects(objects: HitObject[], cs = 0) {
  const data = createEmptyBeatmapData();
  data.difficulty.cs = cs;
  data.difficulty.ar = 5;
  data.general.stackLeniency = 0.7;
  data.timingPoints = [
    { id: 'tp0', time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 1, volume: 80, uninherited: true, kiai: false, omitFirstBarLine: false },
  ];
  data.hitObjects = objects;
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap, { formatVersion: 14 });
  return { beatmap, derived };
}

describe('ppy CheckOffscreenObjects parity', () => {
  it('uses exact ppy CheckOffscreenObjects bounds', () => {
    expect(OFFSCREEN_MIN_X).toBe(-67);
    expect(OFFSCREEN_MIN_Y).toBe(-60);
    expect(OFFSCREEN_MAX_X).toBe(579);
    expect(OFFSCREEN_MAX_Y).toBe(428);
  });

  it('matches all ppy CheckOffscreenObjectsTest circle cases (unit scale=1 and real CS=0)', () => {
    expect(isPointOffscreen(256, 192, 64)).toBe(false);
    expect(isPointOffscreen(5, 5, 64)).toBe(false);
    expect(isPointOffscreen(0, 0, 64)).toBe(true);
    const unitOff5 = stackOffset(5, 1.0);
    expect(isPointOffscreen(5 + unitOff5, 5 + unitOff5, 64)).toBe(true);

    const r0 = circleRadius(0);
    const s0 = circleScale(0);
    expect(isPointOffscreen(0, 0, r0)).toBe(false);
    expect(isPointOffscreen(0, -6, r0)).toBe(true);
    expect(isPointOffscreen(-12.5, 192, r0)).toBe(false);
    expect(isPointOffscreen(-12.7, 192, r0)).toBe(true);
    expect(isPointOffscreen(524.5, 192, r0)).toBe(false);
    expect(isPointOffscreen(524.7, 192, r0)).toBe(true);
    expect(isPointOffscreen(256, 373.5, r0)).toBe(false);
    expect(isPointOffscreen(256, 373.7, r0)).toBe(true);
    expect(isPointOffscreen(-4, -4, r0)).toBe(false);
    const stack1 = stackOffset(1, s0);
    expect(isPointOffscreen(-4 + stack1, -4 + stack1, r0)).toBe(true);
  });

  it('matches all ppy CheckOffscreenObjectsTest slider cases', () => {
    const center = computeSliderPath([{ x: 420, y: 240, type: 'L' }, { x: 320, y: 240 }]);
    expect(isPolylineOffscreen(center.path, { x: 420, y: 240 }, 0, 64)).toBe(false);

    const nearEdge = computeSliderPath([{ x: 256, y: 192, type: 'L' }, { x: 256, y: 5 }]);
    expect(isPolylineOffscreen(nearEdge.path, { x: 256, y: 192 }, 0, 64)).toBe(false);
    expect(isPolylineOffscreen(nearEdge.path, { x: 256, y: 192 }, stackOffset(5, 1.0), 64)).toBe(true);

    const offStart = computeSliderPath([{ x: 0, y: 0, type: 'L' }, { x: 256, y: 192 }]);
    expect(isPolylineOffscreen(offStart.path, { x: 0, y: 0 }, 0, 64)).toBe(true);

    const offEnd = computeSliderPath([{ x: 256, y: 192, type: 'L' }, { x: 0, y: 0 }]);
    expect(isPolylineOffscreen(offEnd.path, { x: 256, y: 192 }, 0, 64)).toBe(true);

    const arc = computeSliderPath([
      { x: 256, y: 192, type: 'P' },
      { x: 156, y: -8 },
      { x: 356, y: -8 },
    ]);
    expect(isPolylineOffscreen(arc.path, { x: 256, y: 192 }, 0, circleRadius(0))).toBe(true);

    const anchored = computeSliderPath(
      [{ x: 150, y: 192, type: 'B' }, { x: -200, y: -200 }, { x: 350, y: 192 }],
      { expectedDistance: 200, formatVersion: 14 },
    );
    expect(isPolylineOffscreen(anchored.path, { x: 150, y: 192 }, 0, circleRadius(5))).toBe(false);
  });

  it('excludes spinners and recomputes stacking live during preview', () => {
    const { derived } = deriveObjects(
      [
        makeCircle('c1', -4, -4, 3000),
        makeCircle('c2', -4, -4, 3100),
        makeCircle('c3', -4, -4, 3200),
        makeSpinner('sp', 4000, 5000),
      ],
      0,
    );
    const ids = collectOffscreenObjectIds(derived.objects, derived.circleRadius, derived.circleScale);
    expect(ids.has('c1')).toBe(true);
    expect(ids.has('c2')).toBe(true);
    expect(ids.has('c3')).toBe(false);
    expect(ids.has('sp')).toBe(false);

    const previewMoved = derived.objects.map((d) =>
      d.object.id === 'c1' ? { ...d, object: { ...d.object, x: 256, y: 192 }, endX: 256, endY: 192 } : d,
    );
    const previewIds = collectOffscreenObjectIds(previewMoved, derived.circleRadius, derived.circleScale, {
      version: derived.formatVersion,
      stackLeniency: 0.7,
      timePreempt: derived.preempt,
    });
    expect(previewIds.has('c1')).toBe(false);
    expect(previewIds.has('c2')).toBe(true);
    expect(previewIds.has('c3')).toBe(false);
  });

  it('draws translucent red highlight only on offscreen objects in objectRenderer', () => {
    const { derived } = deriveObjects(
      [
        makeCircle('on', 256, 192, 1000),
        makeCircle('off', 0, -10, 1000),
        makeSlider('sl-off', [{ x: 256, y: 192, type: 'L' }, { x: 256, y: -12 }], 204, 1000, 1),
        makeSpinner('sp', 1000, 2000),
      ],
      0,
    );
    const offIds = collectOffscreenObjectIds(derived.objects, derived.circleRadius, derived.circleScale);
    expect(isDerivedObjectOffscreen(derived.objects[0], derived.circleRadius, derived.circleScale)).toBe(false);
    expect(isDerivedObjectOffscreen(derived.objects[1], derived.circleRadius, derived.circleScale)).toBe(true);
    expect(isDerivedObjectOffscreen(derived.objects[2], derived.circleRadius, derived.circleScale)).toBe(true);
    expect(isDerivedObjectOffscreen(derived.objects[3], derived.circleRadius, derived.circleScale)).toBe(false);

    const fills: { style: string; alpha: number }[] = [];
    const ctx = {
      canvas: null,
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'center',
      textBaseline: 'middle',
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      fill() {
        fills.push({ style: String(this.fillStyle), alpha: this.globalAlpha });
      },
      stroke: vi.fn(),
      fillText: vi.fn(),
      drawImage: vi.fn(),
      setLineDash: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const sliderHighlight = vi.fn();
    const params = {
      ctx,
      time: 950,
      preempt: derived.preempt,
      fadeIn: derived.fadeIn,
      radius: derived.circleRadius * 0.92,
      scale: derived.circleScale,
      bodyCache: new SliderBodyCache({ render: () => null }),
      comboColourOf: () => [0, 180, 255] as [number, number, number],
      comboNumberOf: () => 1,
      mode: 'editor' as const,
      isOffscreen: (obj: HitObject) => offIds.has(obj.id),
      drawSliderOffscreenHighlight: sliderHighlight,
    };

    drawDerivedObject(params, derived.objects[0]);
    expect(fills.some((f) => f.style === OFFSCREEN_HIGHLIGHT_RGB)).toBe(false);

    fills.length = 0;
    drawDerivedObject(params, derived.objects[1]);
    const redFills = fills.filter((f) => f.style === OFFSCREEN_HIGHLIGHT_RGB);
    expect(redFills).toHaveLength(1);
    expect(redFills[0].alpha).toBeCloseTo(OFFSCREEN_HIGHLIGHT_ALPHA, 4);

    drawDerivedObject(params, derived.objects[2]);
    expect(sliderHighlight).toHaveBeenCalledTimes(1);

    fills.length = 0;
    drawDerivedObject(params, derived.objects[3]);
    expect(fills.some((f) => f.style === OFFSCREEN_HIGHLIGHT_RGB)).toBe(false);
  });
});

describe('Offscreen warning popup & sequential left-to-right jump', () => {
  it('collects offscreen objects sorted left-to-right along timeline with stable tie-breaking', () => {
    const { derived } = deriveObjects(
      [
        makeCircle('late', -50, 100, 5000),
        makeCircle('on', 256, 192, 1000),
        makeCircle('same-a', -50, 100, 2000),
        makeCircle('same-b', 600, 100, 2000),
        makeSlider('early-sl', [{ x: 256, y: 192, type: 'L' }, { x: 256, y: -20 }], 212, 800, 1),
        makeSpinner('sp', 1500, 2500),
      ],
      0,
    );
    const items = collectOffscreenObjects(derived.objects, derived.circleRadius, derived.circleScale);
    expect(items).toEqual([
      { id: 'early-sl', time: 800 },
      { id: 'same-a', time: 2000 },
      { id: 'same-b', time: 2000 },
      { id: 'late', time: 5000 },
    ]);
  });

  it('steps left-to-right through all offscreen objects including coincident timestamps and wraps around', () => {
    const items = [
      { id: 'a', time: 1000 },
      { id: 'b', time: 2000 },
      { id: 'c', time: 2000 },
      { id: 'd', time: 5000 },
    ];
    let currentTime = 0;
    let cursor: { id: string; time: number } | null = null;

    const visited: string[] = [];
    for (let step = 0; step < 6; step++) {
      const target = pickNextOffscreenObject(items, currentTime, cursor);
      expect(target).not.toBeNull();
      visited.push(target!.item.id);
      currentTime = target!.item.time;
      cursor = { id: target!.item.id, time: currentTime };
    }
    expect(visited).toEqual(['a', 'b', 'c', 'd', 'a', 'b']);
  });

  it('handles first offscreen object at t=0, manual scrub, sole selection, and fixing items mid-way', () => {
    const atZero = [
      { id: 'z0', time: 0 },
      { id: 'z1', time: 1500 },
    ];
    expect(pickNextOffscreenObject(atZero, 0, null)).toEqual({ item: { id: 'z0', time: 0 }, index: 0 });
    expect(pickNextOffscreenObject(atZero, 0, { id: 'z0', time: 0 })).toEqual({ item: { id: 'z1', time: 1500 }, index: 1 });

    const three = [
      { id: 'a', time: 1000 },
      { id: 'b', time: 2500 },
      { id: 'c', time: 5000 },
    ];
    expect(pickNextOffscreenObject(three, 3000, { id: 'a', time: 1000 })).toEqual({ item: { id: 'c', time: 5000 }, index: 2 });
    expect(pickNextOffscreenObject(three, 6000, { id: 'a', time: 1000 })).toEqual({ item: { id: 'a', time: 1000 }, index: 0 });
    expect(pickNextOffscreenObject(three, 2500, null, 'b')).toEqual({ item: { id: 'c', time: 5000 }, index: 2 });

    const remainingCoincident = [
      { id: 'b', time: 2000 },
      { id: 'd', time: 5000 },
    ];
    expect(pickNextOffscreenObject(remainingCoincident, 2000, { id: 'a', time: 2000 })).toEqual({
      item: { id: 'b', time: 2000 },
      index: 0,
    });
    expect(pickNextOffscreenObject([{ id: 'a', time: 1000 }], 5000, { id: 'd', time: 5000 })).toEqual({
      item: { id: 'a', time: 1000 },
      index: 0,
    });
    expect(pickNextOffscreenObject([], 1000, { id: 'a', time: 1000 })).toBeNull();
  });

  it('formats timestamps and renders persistent OffscreenWarningPopup until count reaches 0', () => {
    expect(formatOffscreenTimestamp(0)).toBe('00:00.000');
    expect(formatOffscreenTimestamp(65432)).toBe('01:05.432');
    expect(formatOffscreenTimestamp(-125)).toBe('-00:00.125');

    expect(
      renderToStaticMarkup(createElement(OffscreenWarningPopup, { items: [], activeIndex: null, onJumpNext: () => {} })),
    ).toBe('');

    const items = [
      { id: 'a', time: 1000 },
      { id: 'b', time: 2500 },
      { id: 'c', time: 65000 },
    ];
    const idleHtml = renderToStaticMarkup(
      createElement(OffscreenWarningPopup, { items, activeIndex: null, onJumpNext: () => {} }),
    );
    expect(idleHtml).toContain('data-testid="offscreen-warning-popup"');
    expect(idleHtml).toContain('data-offscreen-count="3"');
    expect(idleHtml).toContain('点击从时间轴左到右依次跳转');
    expect(idleHtml).not.toContain('关闭');

    const activeHtml = renderToStaticMarkup(
      createElement(OffscreenWarningPopup, { items, activeIndex: 1, onJumpNext: () => {} }),
    );
    expect(activeHtml).toContain('2/3 (00:02.500)');
  });
});
