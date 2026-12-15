// Phase 8：全 fixture round-trip 验收。
// parse(x) → serialize → parse → serialize：模型深度相等 + 文本逐字节一致（冪等）。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseOsu } from '@/editor/import/osuParser';
import { serializeOsu, WRITE_FORMAT_VERSION } from '@/editor/export/osuWriter';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { compareTimingPoints } from '@/editor/beatmap/controlPoints';
import { computeSliderPath } from '@/editor/objects/sliderPath';
import type { EditorBeatmapData } from '@/editor/beatmap/types';

const FIXTURES_DIR = join(__dirname, 'fixtures');

/** 深度比较正规化：剥编辑器内部 id 与「未修改证明」raw 串（物件级/行级；
 *  raw 串在规范重写后必然变化，语义等价性由模型字段 + 写器冪等文本保证）。
 *  pixelLength=null（自动长度）折算为计算长度比较（写器落盘即该值）。
 *  timing 行与写器一致，同刻红线在前，同色保持原序。 */
function normalize(data: EditorBeatmapData): unknown {
  const clone = JSON.parse(
    JSON.stringify(data, (key, v) => (key === 'id' ? undefined : v)),
  ) as EditorBeatmapData;
  for (const o of clone.hitObjects) {
    delete o.raw;
    if (o.kind === 'slider' && o.pixelLength === null) {
      o.pixelLength = computeSliderPath(o.curvePoints, { expectedDistance: null, formatVersion: WRITE_FORMAT_VERSION }).distance;
    }
  }
  for (const r of clone.timingPoints) delete r.raw;
  clone.timingPoints.sort(compareTimingPoints);
  return clone;
}

// 全量 fixture（v128 的两张坐标精度会在 v14 写出时截断，单独处理）。
const ROUND_TRIP_ALL = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.osu'));
const V128_FIXTURES = new Set(['hitobject-coordinates-lazer.osu', 'multi-segment-slider.osu', 'per-slider-node-sample-settings.osu']);

describe('fixture round-trip：parse → serialize → parse 深度相等 + serialize 冪等', () => {
  for (const name of ROUND_TRIP_ALL) {
    it(name, () => {
      const text = readFileSync(join(FIXTURES_DIR, name), 'utf8');
      const r1 = parseOsu(text);
      const out1 = serializeOsu(r1.data);
      const r2 = parseOsu(out1);
      const out2 = serializeOsu(r2.data);

      // 写器冪等：二次序列化与一次序列化逐字节一致。
      expect(out2).toBe(out1);
      // 模型深度相等（v128 坐标截断除外：二次解析后一致）。
      expect(normalize(r2.data)).toEqual(normalize(V128_FIXTURES.has(name) ? parseOsu(out1).data : r1.data));
      // 坏行不丢：二次解析 warning 数不少于一（等价行仍在）。
      expect(r2.warnings.length).toBe(r1.warnings.length);
    });
  }
});

describe('未建模内容字节级保留（full-coverage.osu）', () => {
  const text = readFileSync(join(FIXTURES_DIR, 'full-coverage.osu'), 'utf8');
  const out = serializeOsu(parseOsu(text).data);

  it('未知 section 原样（含内容与非 ASCII）', () => {
    expect(out).toContain('[UnknownSection]\nfoo: bar\n保持原样 123\n');
    expect(out).toContain('[Variables]\n$colour=255,0,0\n');
  });

  it('区段内注释/空行/未知键原样', () => {
    expect(out).toContain('UnknownGeneralKey: keepme');
    expect(out).toContain('// 区段内注释');
    expect(out).toContain('// 首个红线');
    expect(out).toContain('// 圈：继承全部');
  });

  it('坏行（broken timing line）原样保留且二次解析仍 warning', () => {
    expect(out).toContain('broken,timing,line');
    const r2 = parseOsu(out);
    expect(r2.warnings.some((w) => w.text === 'broken,timing,line')).toBe(true);
  });

  it('storyboard 行原样（Sprite/命令行/Sample）', () => {
    expect(out).toContain('Sprite,Background,Centre,"SB\\star.png",320,240');
    expect(out).toContain('_F,0,1000,2000,0,1');
    expect(out).toContain('Sample,3000,100,"kick.wav",80');
  });

  it('Metadata 行内 // 保留（已建模行从模型重写为 `Key: value` 规范形）', () => {
    expect(out).toContain('Title: Round Trip // 保留行内双斜杠');
  });

  it('尾串/edge 原串未修改原样（2:3:4:70:、0:0:0:0:custom-hit.wav、2|0|8、1:0|0:0|2:3）', () => {
    expect(out).toContain('300,200,600,5,10,2:3:4:70:\n');
    expect(out).toContain('350,250,1100,1,2,0:0:0:0:custom-hit.wav\n');
    expect(out).toContain('2|0|8,1:0|0:0|2:3,0:0:0:0:\n');
  });

  it('Bookmarks 坏项已过滤（已建模内容从模型生成）', () => {
    expect(out).toContain('Bookmarks: 1000,2500,4000');
  });

  it('nan-control-points：NaN 绿行原样保留', () => {
    const t = readFileSync(join(FIXTURES_DIR, 'nan-control-points.osu'), 'utf8');
    const o = serializeOsu(parseOsu(t).data);
    expect(o).toContain('2000,NaN,4,3,0,100,0,1');
  });
});

describe('查询层语义（ppy overlapping-control-points / speedmultiplier-reset）', () => {
  it('等时红绿：绿赢 SV/kiai/样本、红赢 timing（两种文件序）', () => {
    const text = readFileSync(join(FIXTURES_DIR, 'overlapping-control-points.osu'), 'utf8');
    const bm = new EditorBeatmap(parseOsu(text).data);
    const cps = bm.controlPoints;
    expect(cps.svAt(500)).toBeCloseTo(1.5, 5);
    expect(cps.svAt(1500)).toBeCloseTo(1.5, 5);
    expect(cps.svAt(2500)).toBeCloseTo(0.75, 5);
    expect(cps.svAt(3500)).toBeCloseTo(1.5, 5);
    expect(cps.kiaiAt(500)).toBe(true);
    expect(cps.kiaiAt(2500)).toBe(false);
    expect(cps.kiaiAt(3500)).toBe(true);
    expect(cps.samplePointAt(500).sampleSet).toBe('drum');
    expect(cps.samplePointAt(2500).sampleSet).toBe('normal');
    expect(cps.samplePointAt(3500).sampleSet).toBe('drum');
    expect(cps.timingPointAt(500).beatLength).toBe(500);
    expect(cps.timingPointAt(2500).beatLength).toBe(250);
    expect(cps.timingPointAt(3500).beatLength).toBe(500);
  });

  it('红线重置 SV 为 1', () => {
    const text = readFileSync(join(FIXTURES_DIR, 'timingpoint-speedmultiplier-reset.osu'), 'utf8');
    const bm = new EditorBeatmap(parseOsu(text).data);
    expect(bm.controlPoints.svAt(0)).toBeCloseTo(0.5, 5);
    expect(bm.controlPoints.svAt(2000)).toBe(1);
  });

  it('omitFirstBarLine 只随红线（绿行 effects bit3 不影响 timing 胜者）', () => {
    const text = readFileSync(join(FIXTURES_DIR, 'omit-barline-control-points.osu'), 'utf8');
    const bm = new EditorBeatmap(parseOsu(text).data);
    const at = (t: number) => {
      const tp = bm.controlPoints.timingPointAt(t);
      const row = bm.data.timingPoints.find((r) => r.uninherited && r.time === tp.time && r.beatLength === tp.beatLength);
      return row ? (row.effects & 8) !== 0 : false;
    };
    expect(at(500)).toBe(false);
    expect(at(1500)).toBe(true);
    expect(at(2500)).toBe(false);
    expect(at(3500)).toBe(false);
    expect(at(4500)).toBe(false);
    expect(at(5500)).toBe(true);
  });
});

describe('版本语义', () => {
  it('old-stacking（v3）：全部时间 +24ms、legacy 解析', () => {
    const text = readFileSync(join(FIXTURES_DIR, 'old-stacking.osu'), 'utf8');
    const r = parseOsu(text);
    expect(r.formatVersion).toBe(3);
    expect(r.data.timingPoints[0].time).toBe(72);
    expect(r.data.hitObjects[0].time).toBe(32189);
    // round-trip 后时间保持偏移值（写 v14 不再加偏移）。
    const r2 = parseOsu(serializeOsu(r.data));
    expect(r2.data.hitObjects[0].time).toBe(32189);
  });

  it('comments.osu：行内注释剥除 + 整行注释保留', () => {
    const text = readFileSync(join(FIXTURES_DIR, 'comments.osu'), 'utf8');
    const r = parseOsu(text);
    expect(r.data.colours.combo).toEqual([[100, 100, 100]]);
    expect(r.raw.extraLines['Colours']?.length).toBe(5);
  });
});
