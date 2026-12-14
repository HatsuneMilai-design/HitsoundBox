// 试听音效时的音乐避让（Ducking）状态机（纯 TS，可单测）。
//
// 行为约定：
// - 只调节独立 duck 倍率增益，不修改用户音量条或持久化音量；
// - 任意音乐源正在播放时，试听音效前先以 DUCK_ATTACK_MS (120ms) 将音乐渐降至 DUCK_LEVEL (0.2)，
//   等降音到位后再 resolve，避免已缓存音效抢跑；
// - 若当前无音乐播放，0 延迟立即返回；
// - 若音乐已处于压低（ducked）或恢复缓冲期（holding），连点下一条试听音效直接秒播；
// - 音效全部结束后保持 DUCK_HOLD_MS (200ms)，再以 DUCK_RELEASE_MS (350ms) 平滑渐增恢复。

export const DUCK_LEVEL = 0.2;
export const DUCK_ATTACK_MS = 120;
export const DUCK_HOLD_MS = 200;
export const DUCK_RELEASE_MS = 350;

export type DuckState = 'idle' | 'attacking' | 'ducked' | 'holding' | 'releasing';

export interface MusicDuckTarget {
  readonly id: string;
  isPlaying(): boolean;
  setDuckMultiplier(multiplier: number, rampMs: number): void;
  pauseForExternalMusic?: () => void;
}

export interface DuckingClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

const defaultClock: DuckingClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

export class MusicDuckingController {
  private readonly clock: DuckingClock;
  private readonly targets = new Map<string, MusicDuckTarget>();
  private readonly activeTokens = new Set<string>();
  private state: DuckState = 'idle';
  private attackUntil = 0;
  private attackTimer: ReturnType<typeof setTimeout> | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private attackWaiters: Array<() => void> = [];

  constructor(clock: DuckingClock = defaultClock) {
    this.clock = clock;
  }

  get currentState(): DuckState {
    return this.state;
  }

  registerMusicSource(target: MusicDuckTarget): () => void {
    this.targets.set(target.id, target);
    // 若注册时正处于压低态，立刻对齐新源倍率
    if (this.state === 'attacking' || this.state === 'ducked' || this.state === 'holding') {
      target.setDuckMultiplier(DUCK_LEVEL, 0);
    }
    return () => {
      if (this.targets.get(target.id) === target) {
        this.targets.delete(target.id);
      }
    };
  }

  hasPlayingMusic(): boolean {
    for (const target of this.targets.values()) {
      if (target.isPlaying()) return true;
    }
    return false;
  }

  /** 在非编辑器页面播放整曲 / 预览音乐时，暂停后台编辑器音乐避免双歌重叠。 */
  pauseBackgroundMusic(): void {
    for (const target of this.targets.values()) {
      target.pauseForExternalMusic?.();
    }
  }

  requestDuck(token: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    this.activeTokens.add(token);
    this.clearHoldTimer();
    this.clearReleaseTimer();

    if (!this.hasPlayingMusic()) {
      if (this.state !== 'idle') {
        this.clearAttackTimer();
        this.state = 'idle';
        this.applyAll(1, 0);
        this.flushAttackWaiters();
      }
      return Promise.resolve();
    }

    if (this.state === 'ducked' || this.state === 'holding') {
      this.state = 'ducked';
      return Promise.resolve();
    }

    if (this.state === 'attacking') {
      const remaining = Math.max(0, this.attackUntil - this.clock.now());
      if (remaining === 0) {
        this.state = 'ducked';
        return Promise.resolve();
      }
      return this.waitForAttack(signal);
    }

    // idle 或 releasing → 发起渐降
    this.state = 'attacking';
    this.attackUntil = this.clock.now() + DUCK_ATTACK_MS;
    this.applyAll(DUCK_LEVEL, DUCK_ATTACK_MS);
    this.clearAttackTimer();
    this.attackTimer = this.clock.setTimeout(() => {
      this.attackTimer = null;
      if (this.state === 'attacking') {
        this.state = this.activeTokens.size > 0 ? 'ducked' : 'holding';
      }
      this.flushAttackWaiters();
      if (this.activeTokens.size === 0 && this.state === 'holding') {
        this.scheduleHoldRelease();
      }
    }, DUCK_ATTACK_MS);

    return this.waitForAttack(signal);
  }

  releaseDuck(token: string): void {
    if (!this.activeTokens.delete(token)) return;
    if (this.activeTokens.size > 0) return;
    if (this.state === 'idle' || this.state === 'releasing') return;

    if (this.state === 'attacking') {
      // 尚未降完就被取消，直接取消等待并开始恢复
      this.clearAttackTimer();
      this.flushAttackWaiters();
      this.startRelease();
      return;
    }

    this.state = 'holding';
    this.scheduleHoldRelease();
  }

  reset(): void {
    this.activeTokens.clear();
    this.clearAttackTimer();
    this.clearHoldTimer();
    this.clearReleaseTimer();
    this.state = 'idle';
    this.applyAll(1, 0);
    this.flushAttackWaiters();
  }

  private waitForAttack(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = this.attackWaiters.indexOf(done);
        if (idx >= 0) this.attackWaiters.splice(idx, 1);
        resolve();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.attackWaiters.push(done);
    });
  }

  private flushAttackWaiters(): void {
    const list = this.attackWaiters;
    this.attackWaiters = [];
    for (const fn of list) fn();
  }

  private scheduleHoldRelease(): void {
    this.clearHoldTimer();
    this.holdTimer = this.clock.setTimeout(() => {
      this.holdTimer = null;
      if (this.activeTokens.size > 0) return;
      this.startRelease();
    }, DUCK_HOLD_MS);
  }

  private startRelease(): void {
    this.clearReleaseTimer();
    this.state = 'releasing';
    this.applyAll(1, DUCK_RELEASE_MS);
    this.releaseTimer = this.clock.setTimeout(() => {
      this.releaseTimer = null;
      if (this.state === 'releasing') this.state = 'idle';
    }, DUCK_RELEASE_MS);
  }

  private applyAll(multiplier: number, rampMs: number): void {
    for (const target of this.targets.values()) {
      target.setDuckMultiplier(multiplier, rampMs);
    }
  }

  private clearAttackTimer(): void {
    if (this.attackTimer !== null) {
      this.clock.clearTimeout(this.attackTimer);
      this.attackTimer = null;
    }
  }

  private clearHoldTimer(): void {
    if (this.holdTimer !== null) {
      this.clock.clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
  }

  private clearReleaseTimer(): void {
    if (this.releaseTimer !== null) {
      this.clock.clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
  }
}

export const musicDucking = new MusicDuckingController();
