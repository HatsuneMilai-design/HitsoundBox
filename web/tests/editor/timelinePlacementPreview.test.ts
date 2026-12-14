import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController } from '@/editor/input/tools';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawSliderPlacementPreview, sliderPlacementPreview } from '@/editor/timeline/placementPreview';
import { SliderBodyCache, type renderSliderBody } from '@/editor/playfield/sliderBody';

function row(time: number, beatLength: number): TimingPointRow {
  return { time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: beatLength > 0, effects: 0 };
}

function setup(timingPoints: TimingPointRow[] = [row(1000, 500)]) {
  const data = createEmptyBeatmapData();
  data.timingPoints = timingPoints;
  data.difficulty.sliderMultiplier = 1.4;
  const beatmap = new EditorBeatmap(data);
  const history = new EditorHistory(beatmap);
  let playhead = 1000;
  const placement = new PlacementController({
    beatmap,
    history,
    getDivisor: () => 4,
    getPlayheadTime: () => playhead,
    getSliderMultiplier: () => beatmap.data.difficulty.sliderMultiplier,
  });
  placement.setEditMode('objects');
  const preview = () => sliderPlacementPreview(
    placement.getGhost(), beatmap.data.difficulty.sliderMultiplier, beatmap.controlPoints, 14,
  );
  const committedEnd = () => {
    const derived = new EditorDerivedState(beatmap, { formatVersion: 14 });
    const end = derived.objects.at(-1)?.endTime;
    derived.dispose();
    return end;
  };
  return { beatmap, history, placement, preview, committedEnd, setPlayhead: (time: number) => { playhead = time; } };
}

describe('上方时间轴滑条草稿预览', () => {
  it('尚未落头、其他工具与音效模式都不产生时间轴草稿', () => {
    const s = setup();
    expect(s.preview()).toBeNull();
    s.placement.setTool('circle');
    expect(s.preview()).toBeNull();
    s.placement.setTool('spinner');
    s.placement.primaryClick(100, 100);
    expect(s.placement.isPlacing).toBe(true);
    expect(s.preview()).toBeNull();
    s.placement.setTool('slider');
    expect(s.preview()).toBeNull();
    s.placement.setEditMode('sound');
    expect(s.preview()).toBeNull();
  });

  it('只落头时保留起点标记，不虚构滑条时长', () => {
    const s = setup();
    s.placement.setTool('slider');
    s.placement.primaryClick(100, 100);
    expect(s.preview()).toMatchObject({ startTime: 1000, endTime: 1000 });
    expect(s.beatmap.objects).toHaveLength(0);
    expect(s.history.canUndo).toBe(false);
  });

  it.each([
    { cursorX: 110, endTime: 1000 + 10 / 0.28, name: '不足一格的短滑条' },
    { cursorX: 300, endTime: 1625, name: '向下吸附拍长的滑条' },
    { cursorX: 380, endTime: 2000, name: '两拍长滑条' },
  ])('$name 的草稿终点与右键提交后的真实派生终点一致', ({ cursorX, endTime }) => {
    const s = setup();
    s.placement.setTool('slider');
    s.placement.primaryClick(100, 100);
    s.placement.updateCursor(cursorX, 100);
    const preview = s.preview();
    expect(preview).toMatchObject({ startTime: 1000, valid: true });
    expect(preview?.endTime).toBeCloseTo(endTime, 8);
    expect(s.placement.secondaryClick()).toBe('committed');
    expect(s.committedEnd()).toBeCloseTo(preview!.endTime, 8);
    expect(s.preview()).toBeNull();
  });

  it('拖动游标时终点同步变长或缩短，起点固定为落头时间', () => {
    const s = setup();
    s.placement.setTool('slider');
    s.placement.primaryClick(100, 100);
    s.placement.updateCursor(240, 100);
    expect(s.preview()?.endTime).toBeCloseTo(1500);
    s.setPlayhead(2500);
    s.placement.updateCursor(380, 100);
    expect(s.preview()).toMatchObject({ startTime: 1000, endTime: 2000 });
    s.placement.updateCursor(170, 100);
    expect(s.preview()).toMatchObject({ startTime: 1000, endTime: 1250 });
    expect(s.beatmap.objects).toHaveLength(0);
    expect(s.history.dirty).toBe(false);
    expect(s.history.canUndo).toBe(false);
  });

  it('包含红锚点的复合曲线按真实曲线路径和拍长预览，不以控制多边形估算', () => {
    const s = setup();
    s.placement.setTool('slider');
    s.placement.primaryClick(100, 100);
    s.placement.primaryClick(150, 200);
    s.placement.primaryClick(220, 100);
    s.placement.primaryClick(220, 100);
    s.placement.primaryClick(300, 20);
    s.placement.updateCursor(400, 100);
    const ghost = s.placement.getGhost();
    if (ghost?.kind !== 'slider') throw new Error('应为 slider 草稿');
    expect(ghost.anchors[2].red).toBe(true);
    const preview = s.preview();
    expect(preview?.endTime).toBeGreaterThan(1000);
    expect(s.beatmap.objects).toHaveLength(0);
    expect(s.history.canUndo).toBe(false);
    s.placement.secondaryClick();
    expect(s.committedEnd()).toBeCloseTo(preview!.endTime, 8);
    s.history.undo();
    expect(s.beatmap.objects).toHaveLength(0);
    expect(s.history.canUndo).toBe(false);
  });

  it('只使用滑条起点的绿线SV和红线拍长，中途后续控制点不改变整段速度', () => {
    const s = setup([row(1000, 500), row(1000, -50), row(1200, -25), row(1400, 300)]);
    s.placement.setTool('slider');
    s.placement.primaryClick(100, 100);
    s.placement.updateCursor(400, 100); // 300px -> 280px；起点速度0.56px/ms -> 500ms。
    const preview = s.preview();
    expect(preview).toMatchObject({ startTime: 1000, endTime: 1500, valid: true });
    s.placement.secondaryClick();
    expect(s.committedEnd()).toBeCloseTo(preview!.endTime, 8);
  });

  it.each(['cancel', 'tool', 'mode'] as const)('%s 取消草稿后时间轴立即隐藏，不创建物件或撤销步骤', (action) => {
    const s = setup();
    s.placement.setTool('slider');
    s.placement.primaryClick(100, 100);
    s.placement.updateCursor(380, 100);
    expect(s.preview()).not.toBeNull();
    if (action === 'cancel') s.placement.cancel();
    else if (action === 'tool') s.placement.setTool('select');
    else s.placement.setEditMode('sound');
    expect(s.preview()).toBeNull();
    expect(s.beatmap.objects).toHaveLength(0);
    expect(s.history.dirty).toBe(false);
    expect(s.history.canUndo).toBe(false);
  });
});

describe('时间轴草稿的持续体轮廓', () => {
  it.each([0, 0.1, 200])('间距 %spx 使用共享身子与实心圆圈（无虚线）', width => {
    const calls: { kind: string; args: number[] }[] = [];
    const render = vi.fn<typeof renderSliderBody>(() => ({ canvas: {} as HTMLCanvasElement, minX: -14, minY: -14, width: 100, height: 28 }));
    const bodyCache = new SliderBodyCache({ render });
    const setLineDash = vi.fn();
    const ctx = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'center',
      textBaseline: 'middle',
      save() {}, restore() {}, beginPath() {}, setLineDash, moveTo() {}, lineTo() {}, stroke() {},
      fillText() {},
      drawImage: (_image: unknown, ...args: number[]) => calls.push({ kind: 'image', args }),
      roundRect: (...args: number[]) => calls.push({ kind: 'capsule', args }),
      arc: (...args: number[]) => calls.push({ kind: 'node', args }),
      fill: () => calls.push({ kind: 'fill', args: [] }),
    } as unknown as CanvasRenderingContext2D;
    drawSliderPlacementPreview(ctx, { startTime: 1000, endTime: 1000 + width * 10, valid: true }, time => time / 10, 30, 14, { bodyCache });
    if (width > 0) {
      expect(render).toHaveBeenCalledOnce();
      expect(render.mock.calls[0]?.length).toBe(7);
      expect(calls.filter(call => call.kind === 'image')).toHaveLength(1);
    } else {
      expect(render).not.toHaveBeenCalled();
      expect(calls.filter(call => call.kind === 'image')).toHaveLength(0);
    }
    expect(calls.filter(call => call.kind === 'capsule')).toHaveLength(0);
    expect(setLineDash).not.toHaveBeenCalledWith([4, 3]);
    const nodes = calls.filter(call => call.kind === 'node');
    expect(nodes.map(call => call.args[0])).toEqual(width > 0 ? [100, 100, 100 + width, 100 + width] : [100, 100]);
    expect(nodes.every(call => call.args[1] === 30)).toBe(true);
    expect(nodes.filter((_, i) => i % 2 === 0).every(call => call.args[2] === 14)).toBe(true);
    expect(calls.filter(call => call.kind === 'fill')).toHaveLength(width > 0 ? 2 : 1);
  });
});
