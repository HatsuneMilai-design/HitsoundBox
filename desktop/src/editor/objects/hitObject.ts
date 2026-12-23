// Circle/Slider/Spinner 基础助手。滑条速度公式复刻
// osu.Game.Rulesets.Osu/Objects/Slider.cs 与
// osu.Game/Rulesets/Objects/Legacy/LegacyRulesetExtensions.cs（float 精度调整路径）。
// 路径几何属 Phase 3：滑条时长/结束时间一律以「路径长度」为入参或注入提供者。

import type { ControlPoints } from '../beatmap/controlPoints';
import type {
  BaseObject,
  HitCircle,
  HitObject,
  HitSample,
  HitSoundFlags,
  PathPoint,
  Slider,
  Spinner,
} from '../beatmap/types';

/** ppy BASE_SCORING_DISTANCE：speed-adjusted beat length 为 1 秒时的计分距离。 */
export const BASE_SCORING_DISTANCE = 100;

let nextObjectId = 1;

/** 8 位十六进制会话前缀：与旧会话的 ho_N id 天然隔离（书签异步引用旧 id 时不会撞车）。 */
function createSessionPrefix(): string {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Worker 也会复用节点校验，加载模块时不能调用随机数 API。
let sessionIdPrefix: string | undefined;

/** 生成编辑器内部物件 id（会话内唯一即可，无需跨会话稳定）。 */
export function createObjectId(): string {
  sessionIdPrefix ??= `ho_${createSessionPrefix()}`;
  return `${sessionIdPrefix}_${nextObjectId++}`;
}

/**
 * 外部 id 进入模型时（恢复工程/导入带入旧会话 id）抬高计数器，
 * 保证之后 createObjectId 不与已有 id 撞车（撞车会被按 id 删除的链路误伤）。
 * 同时识别旧 ho_N 与本会话的 ho_<8hex>_N 数字后缀。
 */
export function reserveObjectIds(ids: Iterable<string>): void {
  for (const id of ids) {
    const m = /^ho_(?:[0-9a-f]{8}_)?(\d+)$/i.exec(id);
    if (m !== null) {
      const n = Number(m[1]);
      if (Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER) nextObjectId = Math.max(nextObjectId, n + 1);
    }
  }
}

export function defaultHitSound(): HitSoundFlags {
  return { whistle: false, finish: false, clap: false };
}

export function defaultHitSample(): HitSample {
  // stable 落盘缺省（0:0:0:0:）：bank 全继承控制点，序列化写 0:0。
  return { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, normalSetInherit: true, additionSetInherit: true };
}

type BaseInit = { x: number; y: number; time: number; id?: string } & Partial<
  Omit<BaseObject, 'id' | 'x' | 'y' | 'time'>
>;

function baseFields(init: BaseInit): BaseObject {
  return {
    id: init.id ?? createObjectId(),
    x: init.x,
    y: init.y,
    time: init.time,
    newCombo: init.newCombo ?? false,
    comboOffset: init.comboOffset ?? 0,
    hitSound: init.hitSound ?? defaultHitSound(),
    hitSample: init.hitSample ?? defaultHitSample(),
  };
}

export function createCircle(init: BaseInit): HitCircle {
  return { ...baseFields(init), kind: 'circle' };
}

export function createSlider(
  init: BaseInit & Partial<Pick<Slider, 'curvePoints' | 'spanCount' | 'pixelLength' | 'edgeSounds' | 'edgeSets'>>,
): Slider {
  const spanCount = init.spanCount ?? 1;
  const base = baseFields(init);
  return {
    ...base,
    kind: 'slider',
    curvePoints: init.curvePoints ?? ([{ x: init.x, y: init.y }] as PathPoint[]),
    spanCount,
    pixelLength: init.pixelLength ?? null,
    edgeSounds: init.edgeSounds ?? Array.from({ length: spanCount + 1 }, defaultHitSound),
    // 节点 bank 缺省 = 本体 hitSample 拷贝（ppy PopulateNodeSamples 语义；含 inherit 标志）。
    edgeSets:
      init.edgeSets ??
      Array.from({ length: spanCount + 1 }, () => ({
        normalSet: base.hitSample.normalSet,
        additionSet: base.hitSample.additionSet,
        ...(base.hitSample.normalSetInherit ? { normalSetInherit: true } : null),
        ...(base.hitSample.additionSetInherit ? { additionSetInherit: true } : null),
      })),
  };
}

export function createSpinner(init: Omit<BaseInit, 'x' | 'y'> & { endTime: number }): Spinner {
  // ppy 解析时 spinner 位置固定为 playfield 中心。
  return { ...baseFields({ x: 256, y: 192, ...init }), kind: 'spinner', endTime: init.endTime };
}

/**
 * 复刻 LegacyRulesetExtensions.GetPrecisionAdjustedBeatLength（osu 分支）：
 * SV 先经 BindableDouble clamp 到 [0.1,10]（见 ControlPoints.svAt），
 * 这里再做 float 精度的 bpmMultiplier 调整。
 */
export function precisionAdjustedBeatLength(redBeatLength: number, svMultiplier: number): number {
  const svAsBeatLength = -100 / svMultiplier;
  const bpmMultiplier = svAsBeatLength < 0 ? Math.min(1000, Math.max(10, Math.fround(-svAsBeatLength))) / 100 : 1;
  return redBeatLength * bpmMultiplier;
}

/** velocity = 100 × sliderMultiplier / adjustedBeatLength（px/ms）。 */
export function sliderVelocityAt(time: number, sliderMultiplier: number, controlPoints: ControlPoints): number {
  const red = controlPoints.timingPointAt(time);
  const adjusted = precisionAdjustedBeatLength(red.beatLength, controlPoints.svAt(time));
  return (BASE_SCORING_DISTANCE * sliderMultiplier) / adjusted;
}

/** 整根滑条时长：spanCount × pathLength / velocity。 */
export function sliderDuration(
  slider: Slider,
  pathLength: number,
  sliderMultiplier: number,
  controlPoints: ControlPoints,
): number {
  return (slider.spanCount * pathLength) / sliderVelocityAt(slider.time, sliderMultiplier, controlPoints);
}

/** 单 span 时长 = duration / spanCount = pathLength / velocity。 */
export function sliderSpanDuration(
  slider: Slider,
  pathLength: number,
  sliderMultiplier: number,
  controlPoints: ControlPoints,
): number {
  return sliderDuration(slider, pathLength, sliderMultiplier, controlPoints) / slider.spanCount;
}

/**
 * 物件结束时间。circle=time，spinner=endTime 字段；
 * slider 需要时长提供者（Phase 3 由路径几何给出），缺失时抛错而非静默返回错误值。
 */
export function endTimeOf(obj: HitObject, sliderDurationProvider?: (slider: Slider) => number): number {
  switch (obj.kind) {
    case 'circle':
      return obj.time;
    case 'spinner':
      return obj.endTime;
    case 'slider':
      if (!sliderDurationProvider) throw new Error('slider 的 endTime 需要路径长度提供者（Phase 3 几何）');
      return obj.time + sliderDurationProvider(obj);
  }
}
