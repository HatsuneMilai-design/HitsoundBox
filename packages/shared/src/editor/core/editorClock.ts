// 演示时钟：Playfield 与 Timeline 共用的播放/暂停/seek 状态源。
// 语义与 Phase 3 PlayfieldCanvas 内嵌时钟一致（performance.now 基准，暂停冻结）。
// Phase 5 接入真实音频时由 AudioClock 实现同一接口替换之（订阅点不变：
// 状态变更（play/pause/seek）发事件，逐帧时间由各渲染方 rAF 采样 currentTime）。

export type ClockListener = () => void;

/**
 * 编辑器时钟接口（Playfield/Timeline/交互层共用）。
 * EditorClock（演示时钟）与 audio/AudioClock（音频主时钟）都实现它；
 * canvas 只依赖本接口，实例化点在 EditorView 替换。
 */
export interface EditorClockLike {
  readonly isPlaying: boolean;
  /** 当前谱面时间（ms）。播放中由实现方按主时钟推导，暂停时冻结。 */
  readonly currentTime: number;
  play(): void;
  pause(): void;
  seek(time: number): void;
  /** 状态变更订阅（play/pause/seek；非逐帧）。 */
  subscribe(listener: ClockListener): () => void;
  /** 平滑跳转动画进行中（可选；画面层时钟提供，时间轴据此逐帧跟随）。 */
  readonly seekAnimating?: boolean;
  /** 平滑跳转请求计数（可选；区分新的跳转请求）。 */
  readonly seekSerial?: number;
}

export class EditorClock implements EditorClockLike {
  private playing = false;
  /** 播放起点（performance.now() 基准）。 */
  private startPerf = 0;
  /** 播放起点对应的谱面时间。 */
  private startTime = 0;
  private pausedTime = 0;
  /** 真正的 seek 代际（play/pause 不递增）；排程器据此区分 pause/resume 与跳转。 */
  private seekSerialValue = 0;
  private readonly listeners = new Set<ClockListener>();

  get isPlaying(): boolean {
    return this.playing;
  }

  get currentTime(): number {
    return this.playing ? this.startTime + (performance.now() - this.startPerf) : this.pausedTime;
  }

  get seekSerial(): number {
    return this.seekSerialValue;
  }

  play(): void {
    if (this.playing) return;
    this.playing = true;
    this.startPerf = performance.now();
    this.startTime = this.pausedTime;
    this.emit();
  }

  pause(): void {
    if (!this.playing) return;
    this.pausedTime = this.currentTime;
    this.playing = false;
    this.emit();
  }

  seek(time: number): void {
    const t = Math.max(0, time);
    if (this.playing) {
      this.startPerf = performance.now();
      this.startTime = t;
    } else {
      this.pausedTime = t;
    }
    this.seekSerialValue++;
    this.emit();
  }

  /** 状态变更订阅（play/pause/seek；非逐帧）。 */
  subscribe(listener: ClockListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
