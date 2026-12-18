// 循环声道（遗留项 L2 交付；Sound Editor 音效统一逻辑 A2；2026-10-07 扩展
// sliderwhistle / spinnerspin）。
//
// 语义（ppy/lazer HitObject.CreateSlidingSamples / Spinner.CreateSpinningSamples）：
// - 滑条身子：恒挂「生效音效组的 sliderslide」——bank = 本体 hitSample 继承解析后的
//   有效 normal bank（与事件表 tick 同源：本体样本点 Start + CONTROL_POINT_LENIENCY + 1，
//   effectiveBanks）；volume 随播放位置读取控制点（行尾 volume 不读）。
//   本体 hitSound（.osu 物件行 hitSound 字段，非 edgeSounds）带 whistle 时叠加
//   sliderwhistle——bank = 有效附加组 bank（ppy HIT_WHISTLE 样本用 BankForAdditions），
//   音量/区间同 sliderslide；本体 finish/clap 不产生循环。
// - 转盘：spinnerspin = 首个样本（hitnormal）改名——bank = EndTime+5 控制点处的有效
//   normal bank（与转盘事件同源），继承音量随播放位置变化；编辑器无人转，按 lazer Autoplay
//   （0.05 rad/ms ≈ 477rpm）推算进度，频率 = min(max, base + 进度 × ratio)
//   （lazer DrawableSpinner 常量）；SpinsRequired = 0 时 autoplay 不转 → 不发声。
// - 滑条循环读取本体样本点的序号，按谱面音效组文件替换默认（2026-10-13）；
//   行尾 customIndex / sampleRef / rawFilename 不参与，转盘循环保持官方默认策略。
//
// 架构（sobe 模式，与 scheduler 同哲学）：
// - 纯逻辑（可单测）：buildSlideLoopSpecs 生成全谱循环区间；activeSlideLoopsAt
//   按播放头时间过滤活跃集合；SlideLoopTracker 维护上一帧活跃集合并产出 diff
//   （started/stopped/changed）；键 = loopKey = objectId|name（同一滑条 slide/whistle
//   两条各自独立）。
// - 播放层 SlideLoopPlayer：每帧 update() 按前瞻窗口 [now, now+250ms×rate) 重算计划集合 →
//   diff → 按起点 / 终点的精确 context 时刻排程启动 / 停止（2026-10-08，与 hitsound 排程器同模型；
//   换规格时预取播放头附近的循环样本）——启动（loop=true source 走 sampleCache 共享 context 与预增益总线）/
//   停止（复用 sampleCache 既有淡出路径，防爆音成果不动）/参数变更（bank 变 →
//   重启，volume 变 → 就地调增益）。
//
// seek 安全性论证：活跃集合 = f(播放头位置) 每帧重算，tracker diff 天然收敛——
// ① seek/pause/play/rate 均触发 clock 事件 → reset() 立即停全部循环并清空
//   tracker，下一帧按新位置重建；② 即使事件丢失（如 scrub 中直改时间），下一帧
//   diff 也会把离开区间的循环放入 stopped、把新进入的放入 started，状态必然收敛。
//   暂停/scrub 中 clock.isPlaying=false → update 早退不启动任何循环（静音）。
//
// 多循环叠加：各播各的（tracker 按 loopKey 键控）；循环 voice 计入 sampleCache
// 的 voice 上限，超出时按既有规则淘汰最旧 voice（循环音可被 hitsound 爆发挤掉，
// 下一帧不会自动重启——避免淘汰-重启震荡；seek/区间重进后恢复）。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { SampleSetName } from '../beatmap/types';
import type { EditorClockLike } from '../core/editorClock';
import type { DerivedObject, EditorDerivedState } from '../playfield/derivedState';
import { audioDebug } from '../audio/debugAudio';
import { difficultyRangeMapped } from '../core/difficulty';
import { CONTROL_POINT_LENIENCY, effectiveBanks } from './eventTable';
import type { LoopHandle, SampleCache } from './sampleCache';
import type { SampleResolver } from './sampleResolver';
import { DEFAULT_LOOKAHEAD_MS } from './scheduler';

/** 循环样本名（ppy：滑条身子 sliderslide/sliderwhistle；转盘 spinnerspin）。 */
export type LoopSampleName = 'sliderslide' | 'sliderwhistle' | 'spinnerspin';

/** 循环音规格（滑条 1–2 条、转盘 1 条；区间为整物件 [startTime, endTime)）。 */
export interface SlideLoopSpec {
  objectId: string;
  /** 循环样本名（解析键 {bank}/{name}.wav）。 */
  name: LoopSampleName;
  startTime: number;
  endTime: number;
  /** 生效 bank（继承解析后；sliderwhistle = 附加组 bank，其余 = normal bank）。 */
  bank: SampleSetName;
  /** 生效音量（0–100，继承解析后）。 */
  volume: number;
  /** 严格在控制点时刻生效的后续音量；升序且只包含物件内部的实际变化。 */
  volumeChanges?: readonly { time: number; volume: number }[];
  /** 滑条控制点的有效音效序号；缺省/0为默认，不读滑条行尾序号。 */
  customIndex?: number;
  /** spinnerspin 专用：ppy SpinsRequired（autoplay 进度分母；变频曲线用）。 */
  spinsRequired?: number;
}

/** 循环键（tracker/播放层键控）：同一物件的不同循环样本互不干扰。 */
export function loopKey(spec: Pick<SlideLoopSpec, 'objectId' | 'name'>): string {
  return `${spec.objectId}|${spec.name}`;
}

/**
 * 单滑条 sliderslide 规格（非滑条 → null）。bank/volume 继承解析与事件表 tick 同源：
 * 本体样本点 SamplePointAt(Start + LENIENCY + 1)，effectiveBanks(.normal)。
 */
export function sliderSlideSpec(bm: EditorBeatmap, d: DerivedObject): SlideLoopSpec | null {
  return sliderLoopSpecs(bm, d)[0] ?? null;
}

/**
 * 单滑条全部循环规格（非滑条 → []）：[sliderslide, sliderwhistle?]。
 * ppy CreateSlidingSamples：本体 Samples 的 HIT_NORMAL → sliderslide（恒在）、
 * HIT_WHISTLE → sliderwhistle（本体 hitSound.whistle 时；bank = BankForAdditions）。
 */
export function sliderLoopSpecs(bm: EditorBeatmap, d: DerivedObject): SlideLoopSpec[] {
  const obj = d.object;
  if (obj.kind !== 'slider') return [];
  const point = bm.controlPoints.samplePointAt(obj.time + CONTROL_POINT_LENIENCY + 1, bm.data.general);
  const banks = effectiveBanks(obj.hitSample, point);
  // 滑条行尾 volume 不读（ppy banksOnly）→ 恒取控制点。
  const base = {
    objectId: obj.id, startTime: obj.time, endTime: d.endTime,
    ...controlPointVolumes(bm, obj.time, d.endTime),
    ...(point.sampleIndex > 0 ? { customIndex: point.sampleIndex } : null),
  };
  const out: SlideLoopSpec[] = [{ ...base, name: 'sliderslide', bank: banks.normal }];
  if (obj.hitSound.whistle) out.push({ ...base, name: 'sliderwhistle', bank: banks.addition });
  return out;
}

/** 循环音量使用实际时间，不套用单次击打音的 5ms 宽容。只扫描物件覆盖的控制点。 */
function controlPointVolumes(bm: EditorBeatmap, startTime: number, endTime: number): Pick<SlideLoopSpec, 'volume' | 'volumeChanges'> {
  const volume = bm.controlPoints.samplePointAt(startTime, bm.data.general).volume;
  const changes: { time: number; volume: number }[] = [];
  const rows = bm.controlPoints.rows;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].time <= startTime) lo = mid + 1;
    else hi = mid;
  }
  let lastVolume = volume;
  for (let i = lo; i < rows.length && rows[i].time < endTime; i++) {
    const time = rows[i].time;
    // 同刻红绿线由统一查询选胜者，仅生成一次事件。
    while (i + 1 < rows.length && rows[i + 1].time === time) i++;
    const next = bm.controlPoints.samplePointAt(time, bm.data.general).volume;
    if (next !== lastVolume) changes.push({ time, volume: next });
    lastVolume = next;
  }
  return { volume, ...(changes.length ? { volumeChanges: changes } : null) };
}

/** 跳转或解码延迟后，从当前位置的生效音量起播。 */
export function loopVolumeAt(spec: SlideLoopSpec, time: number): number {
  let volume = spec.volume;
  for (const change of spec.volumeChanges ?? []) {
    if (change.time > time) break;
    volume = change.volume;
  }
  return volume;
}

function sameVolumeChanges(a: SlideLoopSpec, b: SlideLoopSpec): boolean {
  const left = a.volumeChanges ?? [];
  const right = b.volumeChanges ?? [];
  return left === right || (left.length === right.length && left.every((v, i) => v.time === right[i].time && v.volume === right[i].volume));
}

// ---- spinnerspin（lazer DrawableSpinner / Spinner / OsuAutoGenerator 常量）----

/** lazer Spinner.CLEAR_RPM_RANGE（OD 0/5/10）。 */
export const SPINNER_CLEAR_RPM = { min: 90, mid: 150, max: 225 } as const;
/** lazer Spinner.ApplyDefaultsToSelf duration_error。 */
const SPINNER_DURATION_ERROR = 0.0001;
/** lazer OsuAutoGenerator：autoplay 转速 0.05 rad/ms（≈477rpm，as per stable）。 */
export const AUTOPLAY_SPIN_RAD_PER_MS = 0.05;
/** lazer DrawableSpinner.spinning_sample_modulated_base_frequency。 */
export const SPINNER_FREQ_BASE = 20_000 / 44_100;
/** lazer DrawableSpinner.spinning_sample_modulaton_ratio。 */
export const SPINNER_FREQ_RATIO = 40_000 / 44_100;
/** lazer DrawableSpinner.spinning_sample_modulated_max_frequency。 */
export const SPINNER_FREQ_MAX = 100_000 / 44_100;

/** ppy SpinsRequired = (int)(CLEAR_RPM(OD)/60 × 秒 + 0.0001)。 */
export function spinsRequired(od: number, durationMs: number): number {
  const minRps = difficultyRangeMapped(od, SPINNER_CLEAR_RPM.min, SPINNER_CLEAR_RPM.mid, SPINNER_CLEAR_RPM.max) / 60;
  return Math.trunc(minRps * (durationMs / 1000) + SPINNER_DURATION_ERROR);
}

/**
 * 单转盘 spinnerspin 规格（非转盘 / SpinsRequired=0 → null）。
 * ppy CreateSpinningSamples：referenceSample = Samples[0]（hitnormal）→ spinnerspin；
 * bank 仍取 EndTime + LENIENCY；继承音量按循环经过的控制点时间变化。
 */
export function spinnerSpinSpec(bm: EditorBeatmap, d: DerivedObject): SlideLoopSpec | null {
  const obj = d.object;
  if (obj.kind !== 'spinner') return null;
  const required = spinsRequired(bm.data.difficulty.od, d.endTime - obj.time);
  // OsuAutoGenerator：「spinners with 0 spins required will auto-complete - don't bother」
  // → 不转、Tracking 恒 false → spinnerspin 不发声。
  if (required <= 0) return null;
  const point = bm.controlPoints.samplePointAt(d.endTime + CONTROL_POINT_LENIENCY, bm.data.general);
  return {
    objectId: obj.id,
    name: 'spinnerspin',
    startTime: obj.time,
    endTime: d.endTime,
    bank: effectiveBanks(obj.hitSample, point).normal,
    ...(obj.hitSample.volume > 0 ? { volume: obj.hitSample.volume } : controlPointVolumes(bm, obj.time, d.endTime)),
    spinsRequired: required,
  };
}

/**
 * 循环播放速率（AudioBufferSourceNode.playbackRate；变调即 lazer Frequency）：
 * spinnerspin = min(MAX, BASE + progressUnclamped × RATIO)，progressUnclamped =
 * autoplay 已转圈数 / SpinsRequired（lazer DrawableSpinner.Update）；其余循环 = 1。
 */
export function spinnerSpinRate(spec: SlideLoopSpec, timeMs: number): number {
  if (spec.name !== 'spinnerspin' || !spec.spinsRequired) return 1;
  const elapsed = Math.max(0, timeMs - spec.startTime);
  const progressUnclamped = (elapsed * AUTOPLAY_SPIN_RAD_PER_MS) / (2 * Math.PI) / spec.spinsRequired;
  return Math.min(SPINNER_FREQ_MAX, SPINNER_FREQ_BASE + progressUnclamped * SPINNER_FREQ_RATIO);
}

/** lazer DrawableSpinner：spinnerspin 跟踪开始 VolumeTo(1, 300)。 */
export const SPINNER_SPIN_FADE_IN_MS = 300;
/** lazer DrawableSpinner.fade_out_duration：跟踪结束 VolumeTo(0, 240)。 */
export const SPINNER_SPIN_FADE_OUT_MS = 240;

/** 全谱循环区间（纯函数；滑条 slide/whistle + 转盘 spinnerspin；按 startTime 升序，同时刻保持生成序）。 */
export function buildSlideLoopSpecs(bm: EditorBeatmap, derived: EditorDerivedState): SlideLoopSpec[] {
  const out: SlideLoopSpec[] = [];
  for (const d of derived.objects) {
    out.push(...sliderLoopSpecs(bm, d));
    const spin = spinnerSpinSpec(bm, d);
    if (spin) out.push(spin);
  }
  out.sort((a, b) => a.startTime - b.startTime);
  return out;
}

/** 播放头时刻的活跃循环集合：startTime ≤ t < endTime（起点含、终点不含，尾端交 tail 节点音）。 */
export function activeSlideLoopsAt(specs: readonly SlideLoopSpec[], timeMs: number): SlideLoopSpec[] {
  return specs.filter((s) => s.startTime <= timeMs && timeMs < s.endTime);
}

/** 活跃集合 diff：started = 新进入；stopped = 已离开；changed = 仍活跃但 bank/volume 变化。 */
export interface SlideLoopDiff {
  started: SlideLoopSpec[];
  stopped: SlideLoopSpec[];
  changed: { prev: SlideLoopSpec; next: SlideLoopSpec }[];
}

/**
 * 上一帧活跃集合持有者（纯状态机）。update 输入当前帧活跃集合，输出 diff；
 * 同一 loopKey 的 spec 内容变化记入 changed（播放层据 bank/volume 分别重启/调增益）。
 */
export class SlideLoopTracker {
  private readonly current = new Map<string, SlideLoopSpec>();

  /** 当前活跃集合（上一帧 update 输入）。 */
  get active(): readonly SlideLoopSpec[] {
    return [...this.current.values()];
  }

  update(targets: readonly SlideLoopSpec[]): SlideLoopDiff {
    const next = new Map<string, SlideLoopSpec>();
    for (const s of targets) next.set(loopKey(s), s);

    const diff: SlideLoopDiff = { started: [], stopped: [], changed: [] };
    for (const [id, spec] of next) {
      const prev = this.current.get(id);
      if (!prev) {
        diff.started.push(spec);
      } else if (prev.bank !== spec.bank || prev.volume !== spec.volume || !sameVolumeChanges(prev, spec)
        || prev.startTime !== spec.startTime || prev.endTime !== spec.endTime || prev.spinsRequired !== spec.spinsRequired
        || (prev.customIndex ?? 0) !== (spec.customIndex ?? 0)) {
        diff.changed.push({ prev, next: spec });
      }
    }
    for (const [id, spec] of this.current) {
      if (!next.has(id)) diff.stopped.push(spec);
    }

    this.current.clear();
    for (const [id, spec] of next) this.current.set(id, spec);
    return diff;
  }

  reset(): void {
    this.current.clear();
  }
}

export interface SlideLoopPlayerOptions {
  clock: EditorClockLike;
  cache: SampleCache;
  resolver: SampleResolver;
  /** 当前播放速率（谱面 ms → context 秒换算；与 scheduler 同源）。缺省 1。 */
  playbackRate?: () => number;
  /** 活跃循环数变化回调（调试行用）。 */
  onActiveChange?: (count: number) => void;
}

/** 前瞻窗口（谱面 ms，按播放速率缩放；与 hitsound 排程器同值）。 */
export const LOOP_LOOKAHEAD_MS = DEFAULT_LOOKAHEAD_MS;

/** 与前瞻窗口 [fromMs, toMs) 相交的循环（含即将开始的；起点含、终点不含）。 */
export function plannedSlideLoops(specs: readonly SlideLoopSpec[], fromMs: number, toMs: number): SlideLoopSpec[] {
  return specs.filter((s) => s.startTime < toMs && s.endTime > fromMs);
}

/** Sorted starts and maximum subtree ends skip expired intervals, including after arbitrary seeks. */
export class SlideLoopIndex {
  private readonly ordered: SlideLoopSpec[];
  private readonly maxEnds: Float64Array;
  private readonly leaves: number;

  constructor(specs: readonly SlideLoopSpec[] = []) {
    this.ordered = [...specs].sort((a, b) => a.startTime - b.startTime);
    let leaves = 1;
    while (leaves < specs.length) leaves *= 2;
    this.leaves = leaves;
    this.maxEnds = new Float64Array(leaves * 2).fill(-Infinity);
    this.ordered.forEach((spec, i) => { this.maxEnds[leaves + i] = spec.endTime; });
    for (let i = leaves - 1; i > 0; i--) this.maxEnds[i] = Math.max(this.maxEnds[i * 2], this.maxEnds[i * 2 + 1]);
  }

  intersecting(fromMs: number, toMs: number): SlideLoopSpec[] {
    const result: SlideLoopSpec[] = [];
    const visit = (node: number, start: number, end: number) => {
      if (start >= this.ordered.length || this.maxEnds[node] <= fromMs || this.ordered[start].startTime >= toMs) return;
      if (end - start === 1) { result.push(this.ordered[start]); return; }
      const mid = (start + end) >>> 1;
      visit(node * 2, start, mid);
      visit(node * 2 + 1, mid, end);
    };
    visit(1, 0, this.leaves);
    return result;
  }
}

interface LoopEntry {
  handles: LoopHandle[];
  urls: string[];
  spec: SlideLoopSpec;
  /** 终点停止已预排（stopAt）。 */
  stopScheduled: boolean;
}

/**
 * 循环声道播放器：事件表重建（物件增删/音效编辑）→ setSliders 换规格（滑条与转盘循环）并**立即预取全部
 * 循环样本**；每帧 update()（rAF + 后台兜底 interval 双驱动，与 scheduler 同一节拍）；
 * clock 任何状态事件 → reset()（停全部循环 + 清 tracker + 代际失效未完成的解码）。
 *
 * 2026-10-08 前瞻精确排程（修「初次加载谱面时滑条身子音晚到」并与 hitsound 排程器统一模型）：
 * - 活跃判定看前瞻窗口 [now, now + LOOP_LOOKAHEAD_MS × rate)：起点进入窗口即按起点的精确 context 时刻
 *   start(when)（不再等播放头进区间那一帧、晚 0~1 帧）；终点进入窗口即 stopAt 终点的精确时刻
 *   （滑条快速淡出 / spinnerspin 240ms 淡出）——比一帧还短的滑条也能起止。
 * - 样本没解码完就到了起点 → 解码好立即开始（不丢）；时钟事件（暂停 / seek / 变速）→ 立即停，覆盖预排。
 */
export class SlideLoopPlayer {
  private readonly clock: EditorClockLike;
  private readonly cache: SampleCache;
  private readonly resolver: SampleResolver;
  private readonly playbackRate: () => number;
  private readonly onActiveChange: ((count: number) => void) | undefined;
  private readonly unsubscribeClock: () => void;
  private readonly tracker = new SlideLoopTracker();
  /** 键 = loopKey（objectId|name）。 */
  private readonly entries = new Map<string, LoopEntry>();
  /** 唯一启动序号，避免 reset 后旧解码命中新循环。 */
  private nextGeneration = 0;
  private readonly pending = new Map<string, number>();
  /** 启动失败（解析 null / decode 失败）的 loopKey：换规格或 reset 前不重试。 */
  private readonly failed = new Set<string>();
  /** 已结束／被淘汰的循环，离开区间前不重启，避免 voice 上限震荡。 */
  private readonly retired = new Set<string>();

  private index = new SlideLoopIndex();
  private lastPrefetchAt = -Infinity;
  private disposed = false;

  constructor(options: SlideLoopPlayerOptions) {
    this.clock = options.clock;
    this.cache = options.cache;
    this.resolver = options.resolver;
    this.playbackRate = options.playbackRate ?? (() => 1);
    this.onActiveChange = options.onActiveChange;
    this.unsubscribeClock = this.clock.subscribe(() => this.reset());
  }

  /** 当前活跃循环数（含已预排、即将开始的；调试计数/测试断言用）。 */
  get activeLoops(): number {
    return this.entries.size;
  }

  /** 换规格（事件表重建后调用）：代际失效未完成启动，失败清单清零重判；立即预取附近循环样本。 */
  setSliders(specs: readonly SlideLoopSpec[]): void {
    this.index = new SlideLoopIndex(specs);
    this.failed.clear();
    this.retired.clear();
    this.pending.clear();
    for (const s of specs) {
      const entry = this.entries.get(loopKey(s));
      if (!entry) continue;
      const resolved = this.resolver.resolveAll(s.bank, s.name, s.customIndex ?? 0);
      if (entry.urls.length !== resolved.length || entry.urls.some((url, i) => url !== resolved[i])) {
        this.stop(loopKey(s));
      }
    }
    this.prefetchWindow(this.clock.currentTime, true);
  }

  private prefetchWindow(now: number, restart = false): void {
    if (this.disposed) return;
    const rate = Math.max(this.playbackRate(), 0.0001);
    if (!restart && now >= this.lastPrefetchAt && now - this.lastPrefetchAt < 2500 * rate) return;
    if (restart) this.cache.cancelPrefetch?.(this);
    this.lastPrefetchAt = now;
    for (const s of this.index.intersecting(now, now + 5000 * rate)) {
      for (const url of this.resolver.resolveAll(s.bank, s.name, s.customIndex ?? 0)) this.cache.prefetch(url, this);
    }
  }

  /** 每帧调用：前瞻窗口内的循环按精确 context 时刻排程开始 / 停止；参数变更就地处理。 */
  update(): void {
    if (this.disposed || !this.clock.isPlaying) return;
    // 清理已终止句柄（voice 上限淘汰 / 预排停止已到点）：保持 activeLoops/调试计数真实；
    // tracker 不变（不自动重启，避免淘汰-重启震荡；区间重进/reset 后恢复）。
    let changed = false;
    for (const [id, entry] of this.entries) {
      if (entry.handles.every(handle => handle.ended)) {
        this.entries.delete(id);
        this.retired.add(id);
        audioDebug.slideLoopStopped();
        changed = true;
      }
    }
    const now = this.clock.currentTime;
    const rate = Math.max(this.playbackRate(), 0.0001);
    const ctxNow = this.cache.audioContext.currentTime;
    this.prefetchWindow(now);
    const horizon = now + LOOP_LOOKAHEAD_MS * rate;
    /** 谱面时间 → context 时刻（已过 → 现在）。 */
    const ctxAt = (t: number) => ctxNow + Math.max(0, t - now) / rate / 1000;
    const endFade = (s: SlideLoopSpec) => (s.name === 'spinnerspin' ? SPINNER_SPIN_FADE_OUT_MS : 0);

    const diff = this.tracker.update(this.index.intersecting(now, horizon));
    for (const s of diff.stopped) {
      // 播过终点 = 自然结束（滑条快速淡出 / spinnerspin 240ms 淡出，lazer）；编辑删去等 = 立即停。
      const natural = now >= s.endTime;
      changed = this.stop(loopKey(s), natural ? { at: ctxAt(s.endTime), fadeOutMs: endFade(s) } : undefined) || changed;
      this.retired.delete(loopKey(s));
    }
    for (const c of diff.changed) {
      const entry = this.entries.get(loopKey(c.next));
      if (c.prev.bank !== c.next.bank || (c.prev.customIndex ?? 0) !== (c.next.customIndex ?? 0)
        || c.prev.startTime !== c.next.startTime || c.prev.endTime !== c.next.endTime || c.prev.spinsRequired !== c.next.spinsRequired) {
        // bank/序号变 → 换样本重启（音量随新 spec 一并生效）。
        changed = this.stop(loopKey(c.prev)) || changed;
        changed = this.start(c.next, ctxAt(c.next.startTime), c.next.endTime <= horizon ? ctxAt(c.next.endTime) : null) || changed;
      } else if (entry) {
        // 仅 volume 变 → 就地调增益（不重启，无爆音风险窗口）。
        entry.spec = c.next;
        this.scheduleVolume(entry, now, ctxNow, rate);
      }
    }
    for (const s of this.tracker.active) {
      // 重建期间取消的 decode 必须重新排程；pending 防止每帧重复启动。
      changed = this.start(s, ctxAt(s.startTime), s.endTime <= horizon ? ctxAt(s.endTime) : null) || changed;
    }
    // 终点进入窗口 → 预排停止于终点的精确时刻。
    for (const entry of this.entries.values()) {
      if (entry.stopScheduled || entry.spec.endTime > horizon) continue;
      for (const handle of entry.handles) handle.stopAt(ctxAt(entry.spec.endTime), endFade(entry.spec));
      entry.stopScheduled = true;
    }
    // spinnerspin 逐帧变频（lazer DrawableSpinner.Update 每帧写 Frequency）。
    for (const entry of this.entries.values()) {
      if (entry.spec.name === 'spinnerspin' && now >= entry.spec.startTime) {
        for (const handle of entry.handles) handle.setRate(spinnerSpinRate(entry.spec, now));
      }
    }
    if (changed) this.notify();
  }

  /** clock 事件（seek/pause/play/rate）：停全部循环 + 清 tracker（淡出路径；覆盖预排）。 */
  reset(): void {
    this.prefetchWindow(this.clock.currentTime, true);
    this.tracker.reset();
    this.failed.clear();
    this.retired.clear();
    for (const id of [...this.entries.keys()]) this.stop(id);
    this.pending.clear();
    this.notify();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    this.cache.cancelPrefetch?.(this);
    this.unsubscribeClock();
  }

  /** 启动（when = 起点的 context 时刻；stopWhen = 已在窗口内的终点时刻，null = 之后再排）。 */
  private start(spec: SlideLoopSpec, when: number, stopWhen: number | null): boolean {
    const key = loopKey(spec);
    if (this.failed.has(key) || this.retired.has(key) || this.entries.has(key) || this.pending.has(key)) return false;
    const urls = this.resolver.resolveAll(spec.bank, spec.name, spec.customIndex ?? 0);
    if (!urls.length) {
      // 缺失：已计入 resolver.missing；换规格前不重试。
      this.failed.add(key);
      return false;
    }
    const gen = ++this.nextGeneration;
    this.pending.set(key, gen);
    void Promise.allSettled(urls.map(url => this.cache.get(url)))
      .then(results => {
        if (this.disposed || this.pending.get(key) !== gen) return;
        const buffers = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        if (!buffers.length) {
          this.failed.add(key);
          return;
        }
        if (!this.clock.isPlaying || this.clock.currentTime >= spec.endTime) return;
        const spin = spec.name === 'spinnerspin';
        // 解码晚于起点 → 立即开始（不丢）。
        const startAt = Math.max(when, this.cache.audioContext.currentTime);
        const handles = buffers.map(buffer => this.cache.playLoop(buffer, {
          volume: loopVolumeAt(spec, Math.max(spec.startTime, this.clock.currentTime)),
          // 起播速率按当前播放头进度（中途 seek 进转盘不从 base 重来；起点前 = base）。
          rate: spinnerSpinRate(spec, this.clock.currentTime),
          fadeInMs: spin ? SPINNER_SPIN_FADE_IN_MS : 0,
          when: startAt,
        }));
        const entry: LoopEntry = { handles, urls, spec, stopScheduled: false };
        this.scheduleVolume(entry, this.clock.currentTime, this.cache.audioContext.currentTime, Math.max(this.playbackRate(), 0.0001));
        if (stopWhen !== null) {
          for (const handle of handles) handle.stopAt(Math.max(stopWhen, startAt), spin ? SPINNER_SPIN_FADE_OUT_MS : 0);
          entry.stopScheduled = true;
        }
        this.entries.set(key, entry);
        audioDebug.slideLoopStarted();
        this.notify();
      })
      .catch(() => {
        // 取音失败：换规格前不重试（缺失清单在 resolver）。
        if (this.pending.get(key) === gen) this.failed.add(key);
      })
      .finally(() => {
        if (this.pending.get(key) === gen) this.pending.delete(key);
      });
    return true;
  }

  /** 一次排好当前音量及后续变化，跨线精度由音频线程保证；编辑时替换旧计划。 */
  private scheduleVolume(entry: LoopEntry, now: number, ctxNow: number, rate: number): void {
    const { spec, handles } = entry;
    const from = Math.max(now, spec.startTime);
    const at = (time: number) => ctxNow + Math.max(0, time - now) / rate / 1000;
    const schedule = [
      { volume: loopVolumeAt(spec, from), when: at(from) },
      ...(spec.volumeChanges ?? []).filter(change => change.time > from && change.time < spec.endTime)
        .map(change => ({ volume: change.volume, when: at(change.time) })),
    ];
    for (const handle of handles) handle.setVolumeSchedule(schedule);
  }

  /**
   * 停止：缺省立即（既有快速淡出路径，τ=2ms + 10ms 延迟 stop，不裸停）；natural = 自然结束——
   * 已预排停止则保持（让 spinnerspin 240ms 淡出走完），否则按给定时刻 / 淡出停止。
   */
  private stop(key: string, natural?: { at: number; fadeOutMs: number }): boolean {
    this.pending.delete(key);
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.entries.delete(key);
    for (const handle of entry.handles) {
      if (handle.ended) continue;
      if (!natural) handle.stop();
      else if (!entry.stopScheduled) handle.stopAt(natural.at, natural.fadeOutMs);
    }
    audioDebug.slideLoopStopped();
    return true;
  }

  private notify(): void {
    this.onActiveChange?.(this.entries.size);
  }
}

/** 预览选项（spinnerspin：淡入 + 按经过时间变频；缺省 = sliderslide/sliderwhistle 原行为）。 */
export interface PreviewLoopOptions {
  /** 线性淡入（ms）。 */
  fadeInMs?: number;
  /** 经过时间（ms）→ 播放速率；每 PREVIEW_RATE_STEP_MS 更新一次（预览 = 该转盘前 N 秒 autoplay 变频）。 */
  rateAt?: (elapsedMs: number) => number;
  /** 相对试听起点的音量变化（ms），与实际循环共用自动化增益。 */
  volumeChanges?: readonly { time: number; volume: number }[];
}

/** 预览变频步长（ms；经过时间按 tick 计数累加，不依赖墙钟）。 */
export const PREVIEW_RATE_STEP_MS = 20;

/** 当前循环试听（模块级单例：连续点击 / 换图只允许一个活动 loop）。 */
interface PreviewSession {
  generation: number;
  handle: LoopHandle | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  rateTimer: ReturnType<typeof setInterval> | null;
  stopped: boolean;
}

let previewGeneration = 0;
let currentPreview: PreviewSession | null = null;

/** 停止一个试听会话：timer / handle / 当前句柄一并清理；重复调用不会再次 stop。 */
function stopPreviewSession(session: PreviewSession): void {
  if (session.stopped) return;
  session.stopped = true;
  if (session.rateTimer !== null) {
    clearInterval(session.rateTimer);
    session.rateTimer = null;
  }
  if (session.stopTimer !== null) {
    clearTimeout(session.stopTimer);
    session.stopTimer = null;
  }
  const handle = session.handle;
  session.handle = null;
  if (currentPreview === session) currentPreview = null;
  handle?.stop();
}

/** 停止当前循环试听（幂等；新试听开始、离开编辑器 / 换图 / 恢复工程时调用）。 */
export function stopPreviewSlideLoop(): void {
  previewGeneration++;
  if (currentPreview) stopPreviewSession(currentPreview);
}

/**
 * 循环试听：播 durationMs（默认 1s）的循环预览（身子 sliderslide/sliderwhistle、转盘 spinnerspin）。
 * 与排程循环同一发声路径（sampleCache 共享 context + loop=true + 淡出停止）。
 * 同一时刻只有一个预览：新调用先停旧的；旧的 cache.get 晚到 → 代际失效丢弃。
 */
export function previewSlideLoop(
  cache: SampleCache,
  url: string,
  volume: number,
  durationMs = 1000,
  options: PreviewLoopOptions = {},
): void {
  stopPreviewSlideLoop();
  const session: PreviewSession = {
    generation: previewGeneration,
    handle: null,
    stopTimer: null,
    rateTimer: null,
    stopped: false,
  };
  currentPreview = session;
  void cache
    .get(url)
    .then((buffer) => {
      if (session.stopped || session.generation !== previewGeneration) return;
      const { rateAt } = options;
      const handle = cache.playLoop(buffer, {
        volume,
        fadeInMs: options.fadeInMs ?? 0,
        ...(rateAt ? { rate: rateAt(0) } : null),
      });
      session.handle = handle;
      if (options.volumeChanges?.length) {
        const now = cache.audioContext.currentTime;
        handle.setVolumeSchedule([
          { volume, when: now },
          ...options.volumeChanges.filter(change => change.time >= 0 && change.time < durationMs)
            .map(change => ({ volume: change.volume, when: now + change.time / 1000 })),
        ]);
      }
      if (rateAt) {
        let elapsed = 0;
        session.rateTimer = setInterval(() => {
          if (session.stopped) return;
          elapsed += PREVIEW_RATE_STEP_MS;
          handle.setRate(rateAt(elapsed));
        }, PREVIEW_RATE_STEP_MS);
      }
      session.stopTimer = setTimeout(() => stopPreviewSession(session), durationMs);
    })
    .catch(() => {
      // 加载失败：调用方已做缺失提示（不静默约定由面板 notice 承担）。
      if (currentPreview === session) currentPreview = null;
    });
}
