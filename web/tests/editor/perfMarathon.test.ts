// Phase 10：性能基准（方案 N 节：5000 物件图 ≥50fps 的 Node 侧替代/前置证据）。
// 用真实马拉松图 within-temptation-marathon.osu（6503 物件，v9）测量编辑器内核
// 四条主链路的绝对耗时：解析 → EditorBeatmap 构建 → derivedState 全量重算
// （滑条几何 + 滑条事件 + 堆叠）→ hitsound 事件表重建。
// 断言为宽松上限（防回归网），实测数值打印到控制台进测试报告。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { buildHitSoundEvents } from '@/editor/hitsound/eventTable';
import { parseOsu, type OsuParseResult } from '@/editor/import/osuParser';
import { EditorDerivedState } from '@/editor/playfield/derivedState';

const FIXTURE = path.resolve(__dirname, 'fixtures/within-temptation-marathon.osu');

/** 跑 rounds 次取中位数（含 1 次热身），返回毫秒。 */
function measure(fn: () => void, rounds = 3): number {
  fn(); // 热身（JIT/解析缓存）
  const samples: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

describe('perf：6503 物件马拉松图内核基准', () => {
  const text = readFileSync(FIXTURE, 'utf8');

  it('parseOsu 解析 < 2000ms', () => {
    const ms = measure(() => parseOsu(text));
    console.log(`[perf] parseOsu 解析 6503 物件: ${ms.toFixed(1)}ms`);
    expect(ms).toBeLessThan(2000);
  });

  it('全链路：构建 + derivedState 重算 + 事件表重建', () => {
    const parsed = parseOsu(text);
    expect(parsed.data.hitObjects.length).toBe(6503);
    expect(parsed.formatVersion).toBe(9);

    const buildMs = measure(() => {
      new EditorBeatmap(parseOsu(text).data);
    });
    console.log(`[perf] EditorBeatmap 构建（含 combo 重算）: ${buildMs.toFixed(1)}ms`);
    expect(buildMs).toBeLessThan(2000);

    const beatmap = new EditorBeatmap(parsed.data);

    // derivedState 构造即全量重算：computeSliderPath + sliderEvents + 堆叠。
    const derivedMs = measure(() => {
      new EditorDerivedState(beatmap, { formatVersion: parsed.formatVersion }).dispose();
    });
    console.log(`[perf] derivedState 全量重算（滑条几何+事件+堆叠）: ${derivedMs.toFixed(1)}ms`);
    expect(derivedMs).toBeLessThan(1000);

    const derived = new EditorDerivedState(beatmap, { formatVersion: parsed.formatVersion });
    expect(derived.objects.length).toBe(6503);

    const eventsMs = measure(() => {
      buildHitSoundEvents(beatmap, derived);
    });
    const events = buildHitSoundEvents(beatmap, derived);
    console.log(`[perf] hitsound 事件表重建（${events.length} 事件）: ${eventsMs.toFixed(1)}ms`);
    expect(events.length).toBeGreaterThanOrEqual(6503);
    expect(eventsMs).toBeLessThan(1000);

    derived.dispose();
  });

  it('音效编辑后的增量重算（滑条路径按内容复用，2026-10-10）明显快于全量', () => {
    const parsed = parseOsu(text);
    const beatmap = new EditorBeatmap(parsed.data);
    const derived = new EditorDerivedState(beatmap, { formatVersion: parsed.formatVersion });
    const fullMs = measure(() => {
      new EditorDerivedState(beatmap, { formatVersion: parsed.formatVersion }).dispose();
    });
    const target = beatmap.objects[0];
    let on = false;
    const incrementalMs = measure(() => {
      on = !on;
      beatmap.setHitSound(target.id, { whistle: on, finish: false, clap: false });
    });
    console.log(`[perf] 音效编辑后增量重算: ${incrementalMs.toFixed(1)}ms（全量 ${fullMs.toFixed(1)}ms）`);
    expect(incrementalMs).toBeLessThan(fullMs);
    derived.dispose();
  });

  it('重算结果合理性：派生物件时间有序且 endTime ≥ time', () => {
    const parsed: OsuParseResult = parseOsu(text);
    const beatmap = new EditorBeatmap(parsed.data);
    const derived = new EditorDerivedState(beatmap, { formatVersion: parsed.formatVersion });
    for (let i = 1; i < derived.objects.length; i++) {
      expect(derived.objects[i].time).toBeGreaterThanOrEqual(derived.objects[i - 1].time);
    }
    for (const d of derived.objects) expect(d.endTime).toBeGreaterThanOrEqual(d.time - 1e-6);
    derived.dispose();
  });
});
