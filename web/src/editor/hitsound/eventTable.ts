// hitsound 事件表（EDITOR_MIGRATION_PLAN §L）。
// buildHitSoundEvents 为纯函数：EditorBeatmap + EditorDerivedState → 按时间排序的事件表。
// HitSoundEventTable：订阅派生状态、防抖 150ms 重建（sobe 模式），供 scheduler 消费。
//
// ppy 语义落点：
// - ConvertHitObjectParser.convertSoundType：hitnormal 恒在；hitSound 无 Normal 位
//   （本模型即 any(whistle|finish|clap)）时 hitnormal 作为 IsLayered 叠层；全空（None）
//   时 hitnormal 为非叠层普通样本。样本顺序 normal→finish→whistle→clap。
// - LegacyBeatmapDecoder.applySamples 控制点容差：圈/转盘 SamplePointAt(EndTime+5)、
//   滑条本体 SamplePointAt(Start+6)、节点 SamplePointAt(Start+i*Duration/spanCount+5)。
// - Slider.cs PopulateNodeSamples：节点缺省 = 本体样本拷贝（edgeSets 缺省即本体 bank，
//   由物件工厂保证）；tick = 本体 hitnormal 改名 slidertick（bank/volume 随本体）。
// - 继承：volume/customIndex 物件显式值 >0 优先，否则取控制点（控制点 volume=0 再落
//   General.SampleVolume，见 ControlPoints.samplePointAt）。bank 经 effectiveBanks
//   解析（Phase 8：normalSetInherit → 控制点 bank；additionSetInherit → 跟随有效
//   normal bank，对应 ppy SampleBankInfo.EditorAutoBank）。
// - 滑条行尾只读 bank（2026-10-08 ppy 对齐）：ConvertHitObjectParser 对滑条 split[10]
//   用 banksOnly=true，节点 SampleBankInfo 克隆自它 → 滑条节点 / tick / 循环声道的 volume、
//   customIndex 只取控制点，文件名（含音效库绑定 sampleRef，导出即写在该位）不生效。
//   圈/转盘读完整行尾，不受影响。见 sliderSampleExtrasIgnored。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitSample, HitSoundFlags, SampleBankPair, SampleRef, SampleSetName, Slider } from '../beatmap/types';
import type { SamplePointInfo } from '../beatmap/controlPoints';
import type { DerivedObject, EditorDerivedState } from '../playfield/derivedState';

/** ppy LegacyBeatmapDecoder.CONTROL_POINT_LENIENCY。 */
export const CONTROL_POINT_LENIENCY = 5;

export type HitSoundSampleName = 'hitnormal' | 'hitwhistle' | 'hitfinish' | 'hitclap' | 'slidertick';

export interface HitSoundSampleSpec {
  name: HitSoundSampleName;
  bank: SampleSetName;
  /** 继承后有效值（0/1=默认，≥2=自定义槽）。 */
  customIndex: number;
  /** 继承后有效音量（0–100）。 */
  volume: number;
  /** 音效库引用（覆盖 bank/name 解析；F.3）。 */
  sampleRef?: SampleRef;
  /** Phase 9：.osu 自定义文件样本名（内嵌样本通道解析用）。 */
  rawFilename?: string;
  /** hitnormal 专用：无 Normal 位时的叠层标记（ppy IsLayered）。 */
  layered: boolean;
  /**
   * Sound Editor Phase 3：该样本生效侧在物件（或滑条节点）上是否有直写。
   * 'explicit' = 生效侧 bank 已显式指定（.osu 非 0 值 / 面板设置；normalSet=normal
   * 显式选定也算）或物件级 volume > 0 / customIndex > 0 / sampleRef 非空；
   * 'inherited' = 全部随控制点（.osu 0 值 inherit 标记）。slidertick 恒 'inherited'。
   * Sound Lanes（§二十三）用以区分显式/继承标记样式。
   */
  via: 'explicit' | 'inherited';
}

export type HitSoundEventKind = 'circle' | 'spinner' | 'slider-node' | 'slider-tick';

export interface HitSoundEvent {
  /** 事件时间（ms，谱面时间轴）。 */
  time: number;
  objectId: string;
  kind: HitSoundEventKind;
  /** slider-node 专用：0=head、1..spanCount-1=repeat、spanCount=tail。 */
  nodeIndex?: number;
  samples: HitSoundSampleSpec[];
}

interface SampleSource {
  flags: HitSoundFlags;
  banks: SampleBankPair;
  hitSample: HitSample;
  point: SamplePointInfo;
}

/**
 * 有效 bank 对（Phase 8：.osu 尾串 0=inherit 语义，ppy LegacySampleControlPoint.ApplyTo
 * 与 SampleBankInfo.EditorAutoBank）：
 * - normalSetInherit → 控制点 sampleSet；
 * - additionSetInherit → 跟随有效 normal bank（normal 也继承时同取控制点）。
 */
export function effectiveBanks(banks: SampleBankPair, point: SamplePointInfo): { normal: SampleSetName; addition: SampleSetName } {
  const normal = banks.normalSetInherit ? point.sampleSet : banks.normalSet;
  const addition = banks.additionSetInherit ? normal : banks.additionSet;
  return { normal, addition };
}

/** convertSoundType：hitnormal 恒在 + finish/whistle/clap 按位追加。 */
function effectiveSamples(src: SampleSource): HitSoundSampleSpec[] {
  const { flags, hitSample, point } = src;
  const volume = hitSample.volume > 0 ? hitSample.volume : point.volume;
  const customIndex = hitSample.customIndex > 0 ? hitSample.customIndex : point.sampleIndex;
  const layered = flags.whistle || flags.finish || flags.clap;
  const banks = effectiveBanks(src.banks, point);

  // via：生效侧 bank 已显式指定（inherit 标记缺位 = .osu 非 0 值 / 面板设置），
  // 或物件级 volume/customIndex/sampleRef 有直写。hitnormal 看 normal 侧，addition 看 addition 侧。
  const objectExplicit = hitSample.volume > 0 || hitSample.customIndex > 0 || !!hitSample.sampleRef;
  const viaNormal: HitSoundSampleSpec['via'] =
    src.banks.normalSetInherit !== true || objectExplicit ? 'explicit' : 'inherited';
  const viaAddition: HitSoundSampleSpec['via'] =
    src.banks.additionSetInherit !== true || objectExplicit ? 'explicit' : 'inherited';

  const out: HitSoundSampleSpec[] = [
    {
      name: 'hitnormal',
      bank: banks.normal,
      customIndex,
      volume,
      sampleRef: hitSample.sampleRef,
      rawFilename: hitSample.rawFilename,
      layered,
      via: viaNormal,
    },
  ];
  // ppy 顺序：finish → whistle → clap。
  if (flags.finish) {
    out.push({ name: 'hitfinish', bank: banks.addition, customIndex, volume, sampleRef: hitSample.sampleRef, rawFilename: hitSample.rawFilename, layered: false, via: viaAddition });
  }
  if (flags.whistle) {
    out.push({ name: 'hitwhistle', bank: banks.addition, customIndex, volume, sampleRef: hitSample.sampleRef, rawFilename: hitSample.rawFilename, layered: false, via: viaAddition });
  }
  if (flags.clap) {
    out.push({ name: 'hitclap', bank: banks.addition, customIndex, volume, sampleRef: hitSample.sampleRef, rawFilename: hitSample.rawFilename, layered: false, via: viaAddition });
  }
  return out;
}

function objectEvents(bm: EditorBeatmap, d: DerivedObject): HitSoundEvent[] {
  const obj = d.object;
  const general = bm.data.general;
  const cps = bm.controlPoints;
  const at = (t: number) => cps.samplePointAt(t, general);

  if (obj.kind === 'slider') {
    const slider = obj as Slider;
    const events: HitSoundEvent[] = [];

    // 本体样本点（Start + LENIENCY + 1）：tick 的 bank/volume/index 来源
    // （滑条行尾 volume/customIndex 不读 → 直接取控制点，ppy banksOnly）。
    const bodyPoint = at(obj.time + CONTROL_POINT_LENIENCY + 1);
    const bodyVolume = bodyPoint.volume;
    const bodyIndex = bodyPoint.sampleIndex;

    // 节点（head/repeat/tail）：edgeSounds[i] + edgeSets[i]（规格生成与节点试听同源）。
    for (let i = 0; i <= slider.spanCount; i++) {
      // 事件时间：head=time，尾=endTime，中间 = time + i*spanDuration。
      const time = i === 0 ? obj.time : i === slider.spanCount ? d.endTime : obj.time + i * d.spanDuration;
      events.push({
        time,
        objectId: obj.id,
        kind: 'slider-node',
        nodeIndex: i,
        samples: sliderNodeSampleSpecs(bm, d, i),
      });
    }

    // tick：本体 hitnormal 改名 slidertick（bank 为继承后有效值；legacyLastTick 不发声）。
    const tickBank = effectiveBanks(obj.hitSample, bodyPoint).normal;
    for (const e of d.events ?? []) {
      if (e.type !== 'tick') continue;
      events.push({
        time: e.time,
        objectId: obj.id,
        kind: 'slider-tick',
        samples: [
          {
            name: 'slidertick',
            bank: tickBank,
            customIndex: bodyIndex,
            volume: bodyVolume,
            layered: false,
            via: 'inherited', // tick 由事件表合成，无物件直写
          },
        ],
      });
    }
    return events;
  }

  // 圈/转盘：事件于 EndTime（圈=time），控制点查询 EndTime+5。
  const point = at(d.endTime + CONTROL_POINT_LENIENCY);
  return [
    {
      time: d.endTime,
      objectId: obj.id,
      kind: obj.kind,
      samples: effectiveSamples({
        flags: obj.hitSound,
        banks: obj.hitSample,
        hitSample: obj.hitSample,
        point,
      }),
    },
  ];
}

/**
 * 滑条单节点发声样本规格（事件表同一路径：edgeSounds[i]/edgeSets[i] +
 * 节点控制点查询 Start + i*Duration/spanCount + 5，乘前除后保浮点一致；
 * edgeSets 缺省 = 本体 hitSample bank 拷贝含 inherit 标志，ppy PopulateNodeSamples）。
 * 节点试听（Phase 7）复用本函数，保证「试听组合 = 实际发声组合」。
 */
export function sliderNodeSampleSpecs(bm: EditorBeatmap, d: DerivedObject, nodeIndex: number): HitSoundSampleSpec[] {
  const obj = d.object as Slider;
  const totalDuration = d.endTime - obj.time;
  const flags = obj.edgeSounds[nodeIndex] ?? { whistle: false, finish: false, clap: false };
  const sets = obj.edgeSets[nodeIndex] ?? {
    normalSet: obj.hitSample.normalSet,
    additionSet: obj.hitSample.additionSet,
    ...(obj.hitSample.normalSetInherit ? { normalSetInherit: true as const } : null),
    ...(obj.hitSample.additionSetInherit ? { additionSetInherit: true as const } : null),
  };
  const point = bm.controlPoints.samplePointAt(
    obj.time + (nodeIndex * totalDuration) / obj.spanCount + CONTROL_POINT_LENIENCY,
    bm.data.general,
  );
  return effectiveSamples({ flags, banks: sets, hitSample: sliderSampleExtrasIgnored(obj.hitSample), point });
}

/**
 * 滑条行尾的 ppy 有效部分（banksOnly）：只保留 bank 与 inherit 标记；volume / customIndex
 * 归 0（= 取控制点），文件名与音效库绑定去掉（ppy 不读）。数据本身不改，仅用于发声解析。
 */
export function sliderSampleExtrasIgnored(hitSample: HitSample): HitSample {
  return {
    normalSet: hitSample.normalSet,
    additionSet: hitSample.additionSet,
    ...(hitSample.normalSetInherit ? { normalSetInherit: true as const } : null),
    ...(hitSample.additionSetInherit ? { additionSetInherit: true as const } : null),
    customIndex: 0,
    volume: 0,
  };
}

/** 生成按时间排序的 hitsound 事件表（纯函数）。 */
export function buildHitSoundEvents(beatmap: EditorBeatmap, derived: EditorDerivedState): HitSoundEvent[] {
  const out: HitSoundEvent[] = [];
  for (const d of derived.objects) out.push(...objectEvents(beatmap, d));
  out.sort((a, b) => a.time - b.time);
  return out;
}

/** 事件表内全部去重后的解析键（resolver 预取用）。 */
export function collectSampleSpecs(events: readonly HitSoundEvent[]): HitSoundSampleSpec[] {
  const seen = new Set<string>();
  const out: HitSoundSampleSpec[] = [];
  for (const e of events) {
    for (const s of e.samples) {
      const key = `${s.bank}|${s.name}|${s.customIndex}|${s.sampleRef?.entryKey ?? ''}|${s.rawFilename ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

export interface HitSoundEventTableOptions {
  /** 重建防抖（sobe 模式 150ms）。 */
  debounceMs?: number;
}

/**
 * 事件表持有者：订阅派生状态（EditorDerivedState 已在 beatmap 变更后同步重算），
 * 防抖重建并通知订阅方（scheduler 换表 + 预取、调试 UI）。
 */
export class HitSoundEventTable {
  private readonly beatmap: EditorBeatmap;
  private readonly derived: EditorDerivedState;
  private readonly debounceMs: number;
  private readonly unsubscribeDerived: () => void;
  private readonly listeners = new Set<() => void>();

  private table: HitSoundEvent[];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(beatmap: EditorBeatmap, derived: EditorDerivedState, options: HitSoundEventTableOptions = {}) {
    this.beatmap = beatmap;
    this.derived = derived;
    this.debounceMs = options.debounceMs ?? 150;
    this.table = buildHitSoundEvents(beatmap, derived);
    this.unsubscribeDerived = derived.subscribe(() => this.scheduleRebuild());
  }

  get events(): readonly HitSoundEvent[] {
    return this.table;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 立即重建（跳过防抖；撤销/导入等需要即时一致的场景）。 */
  flush(): void {
    if (this.disposed) return;
    this.cancelTimer();
    this.rebuild();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelTimer();
    this.unsubscribeDerived();
    this.listeners.clear();
  }

  private scheduleRebuild(): void {
    if (this.disposed) return;
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.rebuild();
    }, this.debounceMs);
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private rebuild(): void {
    this.table = buildHitSoundEvents(this.beatmap, this.derived);
    for (const l of this.listeners) l();
  }
}
