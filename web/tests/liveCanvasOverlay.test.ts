import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '../src/editor/beatmap/editorBeatmap';
import { parseOsu } from '../src/editor/import/osuParser';
import { createCircle, createSlider, createSpinner } from '../src/editor/objects/hitObject';
import { EditorDerivedState } from '../src/editor/playfield/derivedState';
import {
  drawPlayfieldLiveOverlay,
  drawTimelineLiveOverlay,
  estimateHitObjectEndTime,
  isObjectVisibleOnPlayfield,
  LIVE_OBJECT_FADE_OUT_MS,
  type LiveCanvasOverlaySource,
  type LiveRemoteCursor,
  type LiveRemotePreview,
  type LiveRemoteSelection,
} from '../src/editor/live/liveCanvasOverlay';

interface RecordedCanvas {
  ctx: CanvasRenderingContext2D;
  arcs: Array<{ x: number; y: number; r: number }>;
  texts: string[];
  strokes: number;
  fills: number;
}

function makeMockCanvas(): RecordedCanvas {
  const rec: RecordedCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    arcs: [],
    texts: [],
    strokes: 0,
    fills: 0,
  };
  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    save() {},
    restore() {},
    setTransform() {},
    getTransform() {
      return { a: 1, d: 1 };
    },
    setLineDash() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    roundRect() {},
    arc(x: number, y: number, r: number) {
      rec.arcs.push({ x, y, r });
    },
    stroke() {
      rec.strokes++;
    },
    fill() {
      rec.fills++;
    },
    measureText(text: string) {
      return { width: text.length * 6 };
    },
    fillText(text: string) {
      rec.texts.push(text);
    },
    drawImage() {},
  };
  rec.ctx = ctx as unknown as CanvasRenderingContext2D;
  return rec;
}

function makeDerived(): { beatmap: EditorBeatmap; derived: EditorDerivedState } {
  // AR 9 => preempt = 600ms, BPM 120 => beatLength = 500ms, SV 1.4 => 140 px / 500ms = 0.28 px/ms
  const parsed = parseOsu(
    [
      'osu file format v14',
      '[General]',
      'Mode: 0',
      '[Difficulty]',
      'ApproachRate:9',
      'SliderMultiplier:1.4',
      '[TimingPoints]',
      '0,500,4,1,0,100,1,0',
      '[HitObjects]',
    ].join('\n'),
  );
  const beatmap = new EditorBeatmap(parsed.data);
  const derived = new EditorDerivedState(beatmap);
  return { beatmap, derived };
}

function makeCursor(overrides: Partial<LiveRemoteCursor> & { clientId: string; timeMs: number }): LiveRemoteCursor {
  return {
    username: overrides.clientId,
    color: '#38bdf8',
    area: 'playfield',
    x: 200,
    y: 200,
    renderX: 200,
    renderY: 200,
    isPlaying: false,
    rate: 1,
    followClientId: null,
    difficultyId: null,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeSource(opts: {
  cursors?: LiveRemoteCursor[];
  selections?: LiveRemoteSelection[];
  previews?: LiveRemotePreview[];
  selfClientId?: string;
  selfFollowClientId?: string | null;
}): LiveCanvasOverlaySource {
  return {
    active: true,
    selfClientId: opts.selfClientId ?? 'self',
    selfFollowClientId: opts.selfFollowClientId ?? null,
    currentMapId: 'map-1',
    hostDifficultyId: 'diff-1',
    viewingDifficultyId: 'diff-1',
    cursors: new Map((opts.cursors ?? []).map((c) => [c.clientId, c])),
    selections: new Map((opts.selections ?? []).map((s) => [s.clientId, s])),
    previews: new Map((opts.previews ?? []).map((p) => [p.clientId, p])),
    strokes: new Map(),
    version: 1,
    tick: () => false,
  };
}

describe('liveCanvasOverlay proximity & playfield visibility filtering', () => {
  it('isObjectVisibleOnPlayfield 严格按 [startTime - preempt, endTime + 700ms] 判定', () => {
    expect(isObjectVisibleOnPlayfield(10_000, 10_000, 9_399, 600)).toBe(false);
    expect(isObjectVisibleOnPlayfield(10_000, 10_000, 9_400, 600)).toBe(true);
    expect(isObjectVisibleOnPlayfield(10_000, 10_000, 10_000 + LIVE_OBJECT_FADE_OUT_MS, 600)).toBe(true);
    expect(isObjectVisibleOnPlayfield(10_000, 10_000, 10_000 + LIVE_OBJECT_FADE_OUT_MS + 1, 600)).toBe(false);
  });

  it('estimateHitObjectEndTime 正确估算圆圈、滑条与转盘结束时间', () => {
    const { derived } = makeDerived();
    const circle = createCircle({ id: 'c1', time: 5000, x: 100, y: 100 });
    const slider = createSlider({
      id: 's1',
      time: 5000,
      x: 100,
      y: 100,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 240, y: 100, type: null },
      ],
      pixelLength: 140,
      spanCount: 2,
    });
    const spinner = createSpinner({ id: 'sp1', time: 5000, endTime: 8500 });

    expect(estimateHitObjectEndTime(circle, derived)).toBe(5000);
    // 140px at 0.28px/ms = 500ms per span * 2 spans = 1000ms
    expect(estimateHitObjectEndTime(slider, derived)).toBeCloseTo(6000, 1);
    expect(estimateHitObjectEndTime(spinner, derived)).toBe(8500);
  });

  it('对方在远处拖拽/编辑物件时，游玩区不绘制其拖拽预览', () => {
    const { derived } = makeDerived();
    const remoteObj = createCircle({ id: 'far-c', time: 60_000, x: 256, y: 192 });
    const source = makeSource({
      cursors: [makeCursor({ clientId: 'peer', timeMs: 60_000 })],
      previews: [
        {
          clientId: 'peer',
          username: 'Peer',
          color: '#38bdf8',
          mapId: 'map-1',
          objects: [remoteObj],
          updatedAt: 1000,
        },
      ],
    });
    const rec = makeMockCanvas();
    drawPlayfieldLiveOverlay(rec.ctx, source, derived, 10_000, { scale: 1, ox: 0, oy: 0 }, 800, 600, 1000);
    expect(rec.arcs).toHaveLength(0);
    expect(rec.strokes).toBe(0);
    expect(rec.fills).toBe(0);
  });

  it('对方在 ±3s 内但拖拽物件尚未进入本端游玩区可见窗时，不绘制空屏幽灵预览', () => {
    const { derived } = makeDerived();
    // AR 9 => preempt = 600ms; currentTime = 10_000 => visible start = 9_400..10_700; obj at 12_000 is outside
    const nearButHidden = createCircle({ id: 'c-12s', time: 12_000, x: 256, y: 192 });
    const source = makeSource({
      cursors: [makeCursor({ clientId: 'peer', area: null, timeMs: 12_000 })],
      previews: [
        {
          clientId: 'peer',
          username: 'Peer',
          color: '#38bdf8',
          mapId: 'map-1',
          objects: [nearButHidden],
          updatedAt: 1000,
        },
      ],
    });
    const rec = makeMockCanvas();
    drawPlayfieldLiveOverlay(rec.ctx, source, derived, 10_000, { scale: 1, ox: 0, oy: 0 }, 800, 600, 1000);
    expect(rec.arcs).toHaveLength(0);
  });

  it('对方在附近且拖拽物件落入本端游玩区可见窗时，正常绘制预览（含跨时段长滑条）', () => {
    const { derived } = makeDerived();
    // 滑条从 8500ms 开始，长度 560px => 2000ms => 结束于 10500ms，在 currentTime=10000ms 时可见
    const longSlider = createSlider({
      id: 's-long',
      time: 8500,
      x: 100,
      y: 120,
      curvePoints: [
        { x: 100, y: 120, type: 'L' },
        { x: 380, y: 120, type: null },
      ],
      pixelLength: 560,
      spanCount: 1,
    });
    const source = makeSource({
      cursors: [makeCursor({ clientId: 'peer', area: null, timeMs: 9500 })],
      previews: [
        {
          clientId: 'peer',
          username: 'Peer',
          color: '#38bdf8',
          mapId: 'map-1',
          objects: [longSlider],
          updatedAt: 1000,
        },
      ],
    });
    const rec = makeMockCanvas();
    drawPlayfieldLiveOverlay(rec.ctx, source, derived, 10_000, { scale: 1, ox: 0, oy: 0 }, 800, 600, 1000);
    expect(rec.arcs.length).toBeGreaterThan(0);
    expect(rec.strokes).toBeGreaterThan(0);
  });

  it('对方在远处全选（Ctrl+A）包含当前时刻物件时，游玩区与时间轴均不绘制其选区环', () => {
    const { beatmap, derived } = makeDerived();
    const circleAt10s = createCircle({ id: 'c-10s', time: 10_000, x: 200, y: 180 });
    beatmap.addObject(circleAt10s);

    const source = makeSource({
      cursors: [makeCursor({ clientId: 'peer', area: null, timeMs: 90_000 })],
      selections: [
        {
          clientId: 'peer',
          username: 'FarPeer',
          color: '#fbbf24',
          ids: new Set(['c-10s']),
        },
      ],
    });

    const playfieldRec = makeMockCanvas();
    drawPlayfieldLiveOverlay(playfieldRec.ctx, source, derived, 10_000, { scale: 1, ox: 0, oy: 0 }, 800, 600, 1000);
    expect(playfieldRec.arcs).toHaveLength(0);
    expect(playfieldRec.texts).toHaveLength(0);

    const timelineRec = makeMockCanvas();
    drawTimelineLiveOverlay(timelineRec.ctx, source, derived, 7000, 13_000, 32, 68, (t) => (t - 7000) * 0.1, 12, 1000);
    expect(timelineRec.arcs).toHaveLength(0);
  });

  it('对方在附近时，仅游玩区实际可见窗内的选中物件才绘制选区环与用户名胶囊', () => {
    const { beatmap, derived } = makeDerived();
    const visibleCircle = createCircle({ id: 'c-vis', time: 10_200, x: 200, y: 180 });
    const invisibleCircle = createCircle({ id: 'c-far', time: 12_000, x: 320, y: 240 });
    beatmap.addObject(visibleCircle);
    beatmap.addObject(invisibleCircle);

    const source = makeSource({
      cursors: [makeCursor({ clientId: 'peer', area: null, timeMs: 11_000 })],
      selections: [
        {
          clientId: 'peer',
          username: 'NearPeer',
          color: '#34d399',
          ids: new Set(['c-vis', 'c-far']),
        },
      ],
    });

    const rec = makeMockCanvas();
    drawPlayfieldLiveOverlay(rec.ctx, source, derived, 10_000, { scale: 1, ox: 0, oy: 0 }, 800, 600, 1000);
    // 只有 c-vis (200, 180) 绘制了选区环，c-far (320, 240) 被过滤
    expect(rec.arcs).toHaveLength(1);
    expect(rec.arcs[0].x).toBe(200);
    expect(rec.arcs[0].y).toBe(180);
  });

  it('对方在时间轴视野内选中物件时，时间轴正常绘制远程选区环', () => {
    const { beatmap, derived } = makeDerived();
    const circleAt10s = createCircle({ id: 'c-10s', time: 10_000, x: 200, y: 180 });
    beatmap.addObject(circleAt10s);

    const source = makeSource({
      cursors: [makeCursor({ clientId: 'peer', area: null, timeMs: 11_500 })],
      selections: [
        {
          clientId: 'peer',
          username: 'NearPeer',
          color: '#34d399',
          ids: new Set(['c-10s']),
        },
      ],
    });

    const timelineRec = makeMockCanvas();
    drawTimelineLiveOverlay(timelineRec.ctx, source, derived, 7000, 13_000, 32, 68, (t) => (t - 7000) * 0.1, 12, 1000);
    expect(timelineRec.arcs).toHaveLength(1);
    expect(timelineRec.arcs[0].x).toBeCloseTo(300, 1);
  });
});
