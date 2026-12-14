import { describe, expect, it } from 'vitest';
import { placeTransformToolbar, transformNumberCommit } from '../../src/editor/transformPopoverPlacement';

describe('transform toolbar placement without a reserved canvas band', () => {
  const bounds = { left: 100, right: 948, top: 120, bottom: 800 };
  const selection = { left: 400, right: 648, top: 400, bottom: 600 };

  it('centres the toolbar 12 CSS px above the selection corners when clear', () => {
    expect(placeTransformToolbar(selection, bounds)).toEqual({ left: 308, top: 332, width: 432, side: 'above' });
  });
  it('flips below a top-edge selection instead of reserving or clamping an upper strip', () => {
    expect(placeTransformToolbar({ ...selection, top: 185 }, bounds)).toEqual({ left: 308, top: 612, width: 432, side: 'below' });
  });
  it('still flips below when the upper corners are outside the canvas', () => {
    expect(placeTransformToolbar({ ...selection, top: -200 }, bounds).side).toBe('below');
  });
  it('flips below when a floating panel obstructs the preferred upper position', () => {
    const panel = { left: 500, right: 800, top: 310, bottom: 390 };
    expect(placeTransformToolbar(selection, bounds, [panel])).toEqual({ left: 308, top: 612, width: 432, side: 'below' });
  });
  it('returns above when the obstruction is removed; unrelated panels do not force a flip', () => {
    const panel = { left: 800, right: 900, top: 300, bottom: 390 };
    expect(placeTransformToolbar(selection, bounds, [panel]).side).toBe('above');
    expect(placeTransformToolbar(selection, bounds).side).toBe('above');
  });
  it('prefers above a bottom-edge selection and does not cover the transport layout', () => {
    expect(placeTransformToolbar({ ...selection, top: 650, bottom: 850 }, bounds).top).toBe(582);
  });
  it('tries the side when both upper and lower edges are outside the available layout', () => {
    expect(placeTransformToolbar({ left: 110, right: 200, top: 130, bottom: 790 }, bounds))
      .toEqual({ left: 212, top: 432, width: 432, side: 'right' });
    expect(placeTransformToolbar({ left: 840, right: 930, top: 130, bottom: 790 }, bounds).side).toBe('left');
  });
  it('fits narrow viewports without depending on selection width', () => {
    expect(placeTransformToolbar({ left: 150, right: 210, top: 400, bottom: 500 }, { left: 20, right: 300, top: 120, bottom: 800 }))
      .toEqual({ left: 20, top: 332, width: 280, side: 'above' });
  });
  it('keeps left- and right-edge selections within the permitted region', () => {
    expect(placeTransformToolbar({ ...selection, left: 100, right: 110 }, bounds).left).toBe(100);
    expect(placeTransformToolbar({ ...selection, left: 940, right: 950 }, bounds).left).toBe(516);
  });
  it('clears visible slider handles above and below without changing the selection corners', () => {
    const handles = [{ x: 524, y: 360 }];
    expect(placeTransformToolbar(selection, bounds, [], handles)).toEqual({ left: 308, top: 284, width: 432, side: 'above' });
    expect(placeTransformToolbar({ ...selection, top: 185 }, bounds, [], [{ x: 524, y: 640 }]))
      .toEqual({ left: 308, top: 660, width: 432, side: 'below' });
    expect(selection).toEqual({ left: 400, right: 648, top: 400, bottom: 600 });
  });
  it('flips below if clearing an external slider handle leaves no upper space', () => {
    expect(placeTransformToolbar(selection, bounds, [], [{ x: 524, y: 180 }]).side).toBe('below');
    expect(placeTransformToolbar(selection, bounds, [], [{ x: 100, y: 180 }]).side).toBe('above');
  });
  it('keeps an extreme all-screen selection usable without resizing the canvas', () => {
    const result = placeTransformToolbar({ left: -100, right: 2000, top: -800, bottom: 1800 }, bounds);
    expect(result.left).toBeGreaterThanOrEqual(bounds.left);
    expect(result.left + result.width).toBeLessThanOrEqual(bounds.right);
    expect(result.top).toBeGreaterThanOrEqual(bounds.top);
    expect(result.top + 56).toBeLessThanOrEqual(bounds.bottom);
    expect(result.width).toBe(432);
  });
  it('avoids an expanded footer even when a large selection forces an inset fallback', () => {
    const footer = { left: 100, right: 948, top: 680, bottom: 800 };
    const result = placeTransformToolbar({ left: 50, right: 1000, top: 130, bottom: 790 }, bounds, [footer]);
    expect(result.top + 56).toBeLessThanOrEqual(footer.top - 8);
  });
});

describe('transform number commits', () => {
  it.each(['', ' ', 'invalid', 'Infinity', 'NaN'])('rejects %j without resetting the current value to zero', (text) => {
    expect(transformNumberCommit(text, 15, -180, 180)).toBeNull();
  });
  it('does not create a commit for unchanged or equivalent text', () => {
    expect(transformNumberCommit('15.0', 15, -180, 180)).toBeNull();
    expect(transformNumberCommit('999', 180, -180, 180)).toBeNull();
  });
  it('accepts zero as an explicit angle and clamps scale input', () => {
    expect(transformNumberCommit('0', 15, -180, 180)).toBe(0);
    expect(transformNumberCommit('450', 100, 10, 400)).toBe(400);
    expect(transformNumberCommit('-20', 100, 10, 400)).toBe(10);
  });
});
