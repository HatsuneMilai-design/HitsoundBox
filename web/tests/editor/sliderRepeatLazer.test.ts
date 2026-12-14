import { describe, expect, it } from 'vitest';
import { sliderRepeatStateAt, type SliderRepeatParams } from '@/editor/playfield/sliderRepeat';

// Observable anchors from ppy/osu 77df204: DrawableSliderRepeat,
// LegacyReverseArrow and DefaultReverseArrow. These aren't implementation snapshots.
const base: SliderRepeatParams = {
  time: 0, sliderTime: 1000, repeatTime: 2000, repeatIndex: 0,
  spanDuration: 1000, preempt: 1200, style: 'legacy', legacyVersion: 2.7,
};
const at = (time: number, extra: Partial<SliderRepeatParams> = {}) => sliderRepeatStateAt({ ...base, ...extra, time });

describe('lazer repeat arrow state', () => {
  it('first far arrow fades for 150ms from S−P without the circle TimeFadeIn factor', () => {
    expect(at(-200).alpha).toBe(0);
    expect(at(-125).alpha).toBeCloseTo(.5, 10);
    expect(at(-50).alpha).toBe(1);
    expect(at(999).alpha).toBe(1);
  });

  it.each([1, 2, 3, 6])('repeat index %i starts at its own T−2D', repeatIndex => {
    const repeatTime = 1000 + (repeatIndex + 1) * 1000;
    const start = repeatTime - 2000, params = { repeatIndex, repeatTime };
    expect(at(start - 1, params).alpha).toBe(0);
    expect(at(start, params).alpha).toBe(0);
    expect(at(start + 75, params).alpha).toBeCloseTo(.5, 10);
    expect(at(start + 150, params).alpha).toBe(1);
  });

  it('100ms later span caps fade-in to D while the first arrow keeps 150ms', () => {
    expect(at(-125, { spanDuration: 100, repeatTime: 1100 }).alpha).toBeCloseTo(.5, 10);
    const later = { spanDuration: 100, repeatTime: 1200, repeatIndex: 1 };
    expect(at(1000, later).alpha).toBe(0);
    expect(at(1050, later).alpha).toBeCloseTo(.5, 10);
    expect(at(1100, later).alpha).toBe(1);
  });

  it('snaking delays only the first opacity by P/3, without restarting its pulse', () => {
    expect(at(200, { snakingIn: true }).alpha).toBe(0);
    const visible = at(275, { snakingIn: true });
    expect(visible.alpha).toBeCloseTo(.5, 10);
    expect(visible.scale).toBeCloseTo(1.0520833333333333, 10);
    expect(at(1075, { snakingIn: true, repeatIndex: 1, repeatTime: 3000 }).alpha).toBeCloseTo(.5, 10);
  });

  it('latest legacy uses a 300ms 1.3→1 OutQuad loop, independent of BPM', () => {
    for (const [elapsed, scale] of [[0, 1.3], [75, 1.16875], [150, 1.075], [285, 1.00075], [300, 1.3]]) {
      expect(at(-200 + elapsed).scale).toBeCloseTo(scale, 10);
      expect(at(-200 + elapsed).rotation).toBe(0);
    }
  });

  it('legacy version 1 pulses linearly and swings ±5.625 degrees', () => {
    const early = at(-125, { legacyVersion: 1 });
    expect(early.scale).toBeCloseTo(1.225, 10);
    expect(early.rotation).toBeCloseTo(2.8125 * Math.PI / 180, 10);
    const late = at(25, { legacyVersion: 1 });
    expect(late.scale).toBeCloseTo(1.075, 10);
    expect(late.rotation).toBeCloseTo(-2.8125 * Math.PI / 180, 10);
  });

  it('legacy hit retains the last actually drawn idle angle and resets pulse scale to 1', () => {
    const memory = { rotation: 0 };
    const idle = at(1999, { legacyVersion: 1, memory });
    const hit = at(2000, { legacyVersion: 1, memory });
    expect(hit.rotation).toBe(idle.rotation);
    expect(hit.scale).toBe(1);
    expect(at(2150, { legacyVersion: 1, memory }).rotation).toBe(idle.rotation);
  });

  it('default uses 35ms out / 250ms in and preserves the last 15ms extrapolation', () => {
    for (const [elapsed, scale] of [[0, 1], [17.5, 1.225], [35, 1.3], [160, 1.075], [285, 1], [299, 1.0009408], [300, 1]]) {
      expect(at(-200 + elapsed, { style: 'default' }).scale).toBeCloseTo(scale, 10);
    }
  });

  it.each(['legacy', 'default'] as const)('%s hit has its own 300ms OutQuad fade and explosion', style => {
    expect(at(2000, { style })).toMatchObject({ alpha: 1, scale: 1 });
    const middle = at(2150, { style });
    expect(middle.alpha).toBeCloseTo(.25, 10);
    expect(middle.scale).toBeCloseTo(style === 'legacy' ? 1.3 : 1.375, 10);
    const pastCircleFade = at(2240, { style });
    expect(pastCircleFade.alpha).toBeCloseTo(.04, 10);
    expect(pastCircleFade.scale).toBeCloseTo(style === 'legacy' ? 1.384 : 1.48, 10);
    expect(at(2300, { style }).alpha).toBe(0);
  });

  it.each([100, 200])('%ims span caps hit lifetime to D', spanDuration => {
    const repeatTime = 1000 + spanDuration;
    const params = { spanDuration, repeatTime };
    expect(at(repeatTime + spanDuration / 2, params)).toMatchObject({ alpha: .25, scale: 1.3 });
    expect(at(repeatTime + spanDuration, params).alpha).toBe(0);
  });

  it('Miss fades linearly without the Hit explosion', () => {
    const missed = at(2150, { result: 'miss' });
    expect(missed.alpha).toBeCloseTo(.5, 10);
    expect(missed.scale).toBeCloseTo(1.0083333333333333, 10);
    expect(at(2300, { result: 'miss' }).alpha).toBe(0);
  });

  it('Idle keeps its own preempt-delayed lifetime', () => {
    expect(at(4199, { result: 'idle' }).alpha).toBe(1);
    expect(at(4200, { result: 'idle' }).alpha).toBe(0);
  });

  it('latest/default seeking is reproducible and invalid durations cannot render', () => {
    const expected = at(2150);
    at(2300); at(-200);
    expect(at(2150)).toEqual(expected);
    for (const spanDuration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(at(2000, { spanDuration }).alpha).toBe(0);
    }
  });
});
