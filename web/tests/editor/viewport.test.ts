import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VISIBLE_MS,
  MAX_VISIBLE_MS,
  MIN_VISIBLE_MS,
  TimelineViewport,
  clampVisibleMs,
  visibleMsToZoom,
  zoomToVisibleMs,
} from '@/editor/timeline/viewport';

describe('clampVisibleMs（可见时长范围对齐 lazer：500–10000ms，默认 6000ms）', () => {
  it('默认值与上下限常量', () => {
    expect(MIN_VISIBLE_MS).toBe(500);
    expect(MAX_VISIBLE_MS).toBe(10000);
    expect(DEFAULT_VISIBLE_MS).toBe(6000);
  });

  it('越界 clamp', () => {
    expect(clampVisibleMs(100)).toBe(500);
    expect(clampVisibleMs(99999)).toBe(10000);
    expect(clampVisibleMs(6000)).toBe(6000);
  });

  it('非有限值回退默认', () => {
    expect(clampVisibleMs(Number.NaN)).toBe(6000);
    expect(clampVisibleMs(Number.POSITIVE_INFINITY)).toBe(6000);
  });
});

describe('timelineZoom 读写转换（zoom = 6000/visibleMs）', () => {
  it('visibleMs → zoom', () => {
    expect(visibleMsToZoom(6000)).toBe(1);
    expect(visibleMsToZoom(500)).toBe(12);
    expect(visibleMsToZoom(10000)).toBeCloseTo(0.6);
  });

  it('zoom → visibleMs（含 clamp 与 0/负值回退）', () => {
    expect(zoomToVisibleMs(1)).toBe(6000);
    expect(zoomToVisibleMs(12)).toBe(500);
    expect(zoomToVisibleMs(100)).toBe(500); // 超出最大缩放 → clamp
    expect(zoomToVisibleMs(0)).toBe(6000); // lazer：TimelineZoom==0 → 默认
    expect(zoomToVisibleMs(-2)).toBe(6000);
  });

  it('viewport 内 round-trip：save 后 load 还原 visibleMs', () => {
    const v = new TimelineViewport();
    const settings = { timelineZoom: 1 };
    v.setWidth(1000);
    v.setVisibleMs(3000);
    v.saveTimelineZoom(settings);
    expect(settings.timelineZoom).toBeCloseTo(2);

    const v2 = new TimelineViewport();
    v2.setWidth(1000);
    v2.loadTimelineZoom(settings);
    expect(v2.visibleDuration).toBeCloseTo(3000);
  });
});

describe('timeToX / xToTime（播放头固定居中）', () => {
  it('互逆', () => {
    const v = new TimelineViewport();
    v.setWidth(1200);
    v.setContentRange(-100000, 100000);
    v.setCenterTime(4000);
    for (const t of [0, 1234.5, 4000, 9000]) {
      expect(v.xToTime(v.timeToX(t))).toBeCloseTo(t, 9);
    }
  });

  it('中心时间映射到 width/2（播放头居中公式 contentX = width/2 − time×pxPerMs）', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.setVisibleMs(5000); // pxPerMs = 0.2
    v.setContentRange(-100000, 100000);
    v.setCenterTime(8000);
    expect(v.pxPerMs).toBeCloseTo(0.2);
    expect(v.contentX(8000)).toBeCloseTo(500 - 8000 * 0.2);
    expect(v.timeToX(8000)).toBeCloseTo(500);
    // 中心右侧 1000ms = +200px
    expect(v.timeToX(9000)).toBeCloseTo(700);
    expect(v.timeToX(7000)).toBeCloseTo(300);
  });

  it('visibleStart/visibleEnd 与中心对称', () => {
    const v = new TimelineViewport();
    v.setWidth(800);
    v.setVisibleMs(4000);
    v.setContentRange(-100000, 100000);
    v.setCenterTime(10000);
    expect(v.visibleStart).toBeCloseTo(8000);
    expect(v.visibleEnd).toBeCloseTo(12000);
  });
});

describe('缩放锚点（缩放后锚点时间保持在鼠标下）', () => {
  it('鼠标位置为锚点缩放', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.setContentRange(-1000000, 1000000);
    v.setCenterTime(5000);
    const anchorX = 200;
    const anchorTime = v.xToTime(anchorX);
    v.zoomBy(2, anchorX);
    expect(v.visibleDuration).toBeCloseTo(3000);
    expect(v.xToTime(anchorX)).toBeCloseTo(anchorTime, 9);
    v.zoomBy(0.5, anchorX);
    expect(v.visibleDuration).toBeCloseTo(6000);
    expect(v.xToTime(anchorX)).toBeCloseTo(anchorTime, 9);
  });

  it('zoomBy 到达边界后不再变', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.setContentRange(-1000000, 1000000);
    v.setCenterTime(5000);
    v.zoomBy(100, 500);
    expect(v.visibleDuration).toBe(500);
    v.zoomBy(0.001, 500);
    expect(v.visibleDuration).toBe(10000);
  });

  it('非法 factor 忽略', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.zoomBy(0, 500);
    v.zoomBy(Number.NaN, 500);
    expect(v.visibleDuration).toBe(6000);
  });
});

describe('滚动 clamp（谱面范围 ±1 屏余量）', () => {
  it('时钟跟随允许无音轨时间走出内容范围，手动滚动仍受原范围限制', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.setVisibleMs(500);
    v.setContentRange(0, 1000);
    v.followTime(20000);
    expect(v.centerTime).toBe(20000);
    expect(v.timeToX(20000)).toBe(500);
    v.setCenterTime(20000);
    expect(v.centerTime).toBe(1250);
    v.followTime(-21);
    expect(v.timeToX(-21)).toBe(500);
  });

  it('中心时间 clamp 在 [start − visible/2, end + visible/2]', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.setVisibleMs(6000);
    v.setContentRange(0, 12000);
    v.setCenterTime(-99999);
    expect(v.centerTime).toBe(-3000);
    v.setCenterTime(99999);
    expect(v.centerTime).toBe(15000);
    v.setCenterTime(6000);
    expect(v.centerTime).toBe(6000);
  });

  it('scrollBy 按像素滚动并 clamp', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.setVisibleMs(6000); // 6ms/px
    v.setContentRange(0, 12000);
    v.setCenterTime(6000);
    v.scrollBy(100); // +600ms
    expect(v.centerTime).toBeCloseTo(6600);
    v.scrollBy(-999999);
    expect(v.centerTime).toBe(-3000);
  });

  it('内容范围变化后重新 clamp', () => {
    const v = new TimelineViewport();
    v.setWidth(1000);
    v.setContentRange(0, 12000);
    v.setCenterTime(15000);
    v.setContentRange(0, 6000);
    expect(v.centerTime).toBe(9000);
  });
});
