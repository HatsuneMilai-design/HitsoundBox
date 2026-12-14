// 编辑区 Alt+滚轮音量（2026-10-08，逐条对照 lazer osu.Game/Overlays/VolumeOverlay、Volume/VolumeMeter、
// Volume/ScrollAdjustsVolume）。纯逻辑，可单测：
// - 三条音量：主音量（主总线，歌曲 + 音效 + 试听）/ 音效（样本总线）/ 音乐（歌曲轨）；0–1，精度 0.01；
// - Alt+滚轮：隐藏时第一格只弹出（lazer Adjust：Hidden → Show）；显示中调整悬停的条，
//   没悬停在条上 = 主音量（用户规则；lazer 是「最后悬停的条保持选中」）；
// - 每格 1%（adjust_step 0.01），连续调整加速 ×1.8 封顶 5、150ms 无操作复位；触控板细粒度累计满 0.01 才落值；
// - 1000ms 无操作且未悬停 → 收起（VOLUME_OVERLAY_HIDE_MS）；本机 localStorage 持久化。

export type VolumeChannel = 'master' | 'effect' | 'music';

export interface Volumes {
  master: number;
  effect: number;
  music: number;
}

/** 缺省全 100%（与改动前响度一致：原主音量 = 歌曲 100%，音效总线不衰减）。 */
export const DEFAULT_VOLUMES: Volumes = { master: 1, effect: 1, music: 1 };

/** lazer VolumeOverlay.schedulePopOut：最后一次操作后 1000ms（且未悬停）收起。 */
export const VOLUME_OVERLAY_HIDE_MS = 1000;

const PRECISION = 0.01;
const ADJUST_STEP = 0.01;
const MAX_ACCELERATION = 5;
const ACCELERATION_MULTIPLIER = 1.8;
const ACCELERATION_RESET_MS = 150;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const roundToPrecision = (v: number) => Math.round(v / PRECISION) * PRECISION;
const normalize = (v: number) => +clamp01(roundToPrecision(v)).toFixed(2);

/**
 * 浏览器 WheelEvent → lazer ScrollDelta.Y：鼠标一格（像素 100 / 行 3 / 页 1）= ±1，上滚为正；
 * 不足一格（触控板细粒度）= precise（按 lazer 累计到精度才落值）。
 */
export function wheelToAmount(e: { deltaY: number; deltaMode: number }): { amount: number; precise: boolean } {
  const perNotch = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;
  const amount = -e.deltaY / perNotch;
  return { amount: amount === 0 ? 0 : amount, precise: Math.abs(amount) < 1 };
}

/** lazer VolumeMeter.adjust（每条音量各一个实例：加速与细粒度累计各自独立）。 */
export class VolumeAdjuster {
  private readonly now: () => number;
  private acceleration = 1;
  private lastAdjustAt = -Infinity;
  private accumulation = 0;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  adjust(current: number, amount: number, precise: boolean): number {
    if (amount === 0) return current;
    const t = this.now();
    if (t - this.lastAdjustAt > ACCELERATION_RESET_MS) this.acceleration = 1;
    this.lastAdjustAt = t;

    const delta = amount * this.acceleration;
    this.acceleration = Math.min(MAX_ACCELERATION, this.acceleration * ACCELERATION_MULTIPLIER);

    let value = current;
    if (precise) {
      this.accumulation += delta * ADJUST_STEP;
      while (Math.abs(this.accumulation) >= PRECISION - 1e-9) {
        const sign = Math.sign(this.accumulation);
        value += sign * PRECISION;
        this.accumulation -= sign * PRECISION;
      }
    } else {
      value += Math.sign(delta) * Math.max(PRECISION, Math.abs(delta * ADJUST_STEP));
    }
    return normalize(value);
  }
}

/** Alt+滚轮决策：隐藏 → 只弹出；显示中 → 调整悬停的条，没悬停 = 主音量。 */
export function altWheelTarget(visible: boolean, hovered: VolumeChannel | null): { show: true; adjust: VolumeChannel | null } {
  if (!visible) return { show: true, adjust: null };
  return { show: true, adjust: hovered ?? 'master' };
}

// ---- 持久化（本机偏好；坏数据 / 存储不可用回退缺省）----

export const VOLUME_STORAGE_KEY = 'osl-editor-volumes';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadVolumes(storage: StorageLike): Volumes {
  try {
    const raw = storage.getItem(VOLUME_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VOLUMES };
    const data = JSON.parse(raw) as Record<string, unknown>;
    const pick = (k: keyof Volumes) => (typeof data[k] === 'number' && Number.isFinite(data[k]) ? normalize(data[k] as number) : DEFAULT_VOLUMES[k]);
    return { master: pick('master'), effect: pick('effect'), music: pick('music') };
  } catch {
    return { ...DEFAULT_VOLUMES };
  }
}

export function saveVolumes(storage: StorageLike, volumes: Volumes): void {
  try {
    storage.setItem(VOLUME_STORAGE_KEY, JSON.stringify({ version: 1, ...volumes }));
  } catch {
    /* 隐私模式 / 配额满：本次会话仍可用 */
  }
}
