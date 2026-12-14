// 给选中物件应用谱面音效（2026-10-08 自定义音效重做 阶段 4）。
//
// applySampleIndex：让物件用序号 N 的谱面音效。按时间顺序逐个处理（边处理边生效，后面的
// 物件看得到前面插的线）——
// - 生效序号（非滑条物件行尾序号 > 0 时以它为准，否则查控制点；滑条行尾序号 ppy 不读）
//   已是 N → 跳过；
// - 非滑条物件自身行尾序号 > 0 → 先清 0（让绿线生效）；
// - 查询点仍不是 N：只更新恰好位于 o.time 的绿线；胜者若是红线 / 位于 (o.time, at] 的行 /
//   物件前的绿线 → 插入新绿线（不得反向修改更早物件）。若 (o.time, at] 已有行，在 at 插，
//   否则在 o.time 插；继承当前胜者行的 SV（红线 → -100）/ 音量 / 音效组 / kiai，只改序号；
// - 「从此处起都改」（用户定）：不插恢复线。
// 查询时刻与事件表同源：圈 time+5、滑条头节点 time+5（本体 time+6 由同一条线覆盖）、
// 转盘 endTime+5。整批一个事务（一步撤销；无改动不产生撤销步）。
//
// applyDraggedSample：拖入浮窗「同时应用到选中物件」——按子音效设组 / 开对应音效，再应用序号：
// hitnormal → SampleSet；hitwhistle/finish/clap → Additions + 开该音效；slidertick / sliderslide →
// 只作用于滑条的 SampleSet；sliderwhistle → 滑条 Additions + 本体 whistle（sliderwhistle 循环）。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject, HitSoundFlags, SampleSetName, Slider, TimingPointRow } from '../beatmap/types';
import {
  AddTimingPointCommand,
  SetHitSampleCommand,
  SetHitSoundCommand,
  UpdateTimingPointCommand,
  type EditorCommand,
} from '../history/commands';
import type { EditorHistory } from '../history/history';
import type { BeatmapSampleName } from './beatmapSamples';
import { CONTROL_POINT_LENIENCY } from './eventTable';
import { setAdditionOps, setBankOps, uniformSliderBankOps, uniformSliderFlagOps } from './soundEditOps';

export interface ApplySampleIndexResult {
  /** 新插入的绿线数。 */
  inserted: number;
  /** 改了序号的已有绿线数。 */
  updated: number;
  /** 清掉物件自身行尾序号的物件数。 */
  cleared: number;
}

/** 物件主样本的控制点查询时刻（与事件表同源）。 */
function sampleQueryTime(o: HitObject): number {
  if (o.kind === 'slider') return o.time + CONTROL_POINT_LENIENCY;
  if (o.kind === 'spinner') return o.endTime + CONTROL_POINT_LENIENCY;
  return o.time + CONTROL_POINT_LENIENCY;
}

/** 继承胜者行属性的新绿线（只改序号）。 */
function inheritedGreenLine(bm: EditorBeatmap, time: number, index: number): TimingPointRow {
  const winner = bm.controlPoints.winnerRowAt(time);
  return {
    time,
    beatLength: winner && !winner.uninherited ? winner.beatLength : -100,
    meter: bm.controlPoints.timingPointAt(time).meter,
    sampleSet: winner?.sampleSet ?? bm.data.general.sampleSet,
    sampleIndex: index,
    volume: winner?.volume ?? 0,
    uninherited: false,
    effects: winner ? winner.effects & 1 : 0,
  };
}

export function applySampleIndex(
  history: EditorHistory,
  bm: EditorBeatmap,
  objects: readonly HitObject[],
  index: number,
  nodeTimesByObjectId?: ReadonlyMap<string, readonly number[]>,
): ApplySampleIndexResult {
  const result: ApplySampleIndexResult = { inserted: 0, updated: 0, cleared: 0 };
  const ordered = [...new Map(objects.map((o) => [o.id, o])).values()].sort((a, b) => a.time - b.time);
  history.begin('应用音效序号');
  // 模型事件合并派发（派生状态只重算一次）；循环内只读物件数据与红绿线（即时更新），不读派生状态。
  bm.beginBatch();
  try {
    for (const snapshot of ordered) {
      const o = bm.getObject(snapshot.id);
      if (!o) continue;
      const at = sampleQueryTime(o);
      const own = o.kind !== 'slider' ? o.hitSample.customIndex : 0;
      if (own > 0 && own === index) continue;
      // 滑条头 / 本体（+5 / +6）各有一个查询点；两条都必须是目标序号。
      const nodes = o.kind === 'slider' ? nodeTimesByObjectId?.get(o.id) : undefined;
      const targets = nodes?.length
        ? [...new Set(nodes)].sort((a, b) => a - b).map((time) => ({
            target: time + CONTROL_POINT_LENIENCY,
            anchorTime: time === o.time ? o.time : Math.round(time),
          }))
        : (o.kind === 'slider' ? [at, at + 1] : [at]).map((target) => ({ target, anchorTime: o.time }));
      if (own > 0) {
        history.execute(new SetHitSampleCommand(o.id, o.hitSample, { ...o.hitSample, customIndex: 0 }));
        result.cleared++;
      }
      for (const { target, anchorTime } of targets) {
        if (bm.controlPoints.samplePointAt(target, bm.data.general).sampleIndex === index) continue;
        // 只更新位于 anchorTime 或之后的胜者绿线；位于物件之前的绿线直接改会反向影响更早物件。
        const winner = bm.controlPoints.winnerRowAt(target);
        if (winner && !winner.uninherited && (winner.time === anchorTime || winner.time === target)) {
          history.execute(new UpdateTimingPointCommand(winner, { ...winner, sampleIndex: index }));
          result.updated++;
        } else {
          // 胜者是红线 / 物件前的绿线：在 anchorTime 插线；若胜者行在 anchorTime 之后，插在查询时刻覆盖它。
          const adjacentEarlier = bm.data.hitObjects.some((other) => other.id !== o.id && other.time < anchorTime && other.time + CONTROL_POINT_LENIENCY >= anchorTime);
          const insertAt = winner && winner.time > anchorTime ? target : (adjacentEarlier ? target : anchorTime);
          history.execute(new AddTimingPointCommand(inheritedGreenLine(bm, insertAt, index)));
          result.inserted++;
        }
      }
    }
  } finally {
    bm.endBatch();
  }
  history.end();
  return result;
}

const ADDITION_FLAG: Partial<Record<BeatmapSampleName, keyof HitSoundFlags>> = {
  hitwhistle: 'whistle',
  hitfinish: 'finish',
  hitclap: 'clap',
};

export function applyDraggedSample(
  history: EditorHistory,
  bm: EditorBeatmap,
  objects: readonly HitObject[],
  bank: SampleSetName,
  name: BeatmapSampleName,
  index: number,
): ApplySampleIndexResult {
  const fresh = () => objects.map((o) => bm.getObject(o.id)).filter((o): o is HitObject => o !== undefined);
  const sliders = () => fresh().filter((o): o is Slider => o.kind === 'slider');
  const others = () => fresh().filter((o) => o.kind !== 'slider');
  const run = (cmds: readonly EditorCommand[]) => {
    for (const c of cmds) history.execute(c);
  };

  history.begin('应用拖入音效');
  // 同 applySampleIndex：事件合并派发。
  bm.beginBatch();
  try {
    const flag = ADDITION_FLAG[name];
    if (name === 'hitnormal') {
      run(setBankOps(others(), 'normal', bank));
      for (const s of sliders()) run(uniformSliderBankOps(s, 'normal', bank));
    } else if (flag) {
      run(setBankOps(others(), 'addition', bank));
      for (const s of sliders()) run(uniformSliderBankOps(s, 'addition', bank));
      run(setAdditionOps(others(), flag, true));
      for (const s of sliders()) run(uniformSliderFlagOps(s, flag, true));
    } else if (name === 'slidertick' || name === 'sliderslide') {
      for (const s of sliders()) run(uniformSliderBankOps(s, 'normal', bank));
    } else if (name === 'sliderwhistle') {
      for (const s of sliders()) run(uniformSliderBankOps(s, 'addition', bank));
      for (const s of sliders()) {
        if (!s.hitSound.whistle) history.execute(new SetHitSoundCommand(s.id, s.hitSound, { ...s.hitSound, whistle: true }));
      }
    }
    const targets = name === 'slidertick' || name === 'sliderslide' || name === 'sliderwhistle' ? sliders() : fresh();
    return applySampleIndex(history, bm, targets, index);
  } finally {
    bm.endBatch();
    history.end();
  }
}
