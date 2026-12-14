// 画布空闲跳帧（2026-10-10 性能）：每帧把「影响画面的输入」拼成签名，与上一帧相同就不重画——
// 暂停且无交互时三块画布（Playfield / 时间轴 / 全览轴）不再每帧整幅重绘（省 GPU / 电量）。
// 兜底：距上次真正绘制超过 maxIdleMs 一律重画一次（签名漏掉的输入——异步加载的字体 / 图片、
// 未发事件的数据改动——最多晚这么久显示出来）；invalidate() 强制下一帧重画（尺寸变化等）。

/** 兜底重画间隔（ms）。 */
export const FRAME_GATE_MAX_IDLE_MS = 500;

export class FrameGate {
  private lastSignature: string | null = null;
  private lastDrawAt = -Infinity;
  private readonly maxIdleMs: number;

  constructor(maxIdleMs = FRAME_GATE_MAX_IDLE_MS) {
    this.maxIdleMs = maxIdleMs;
  }

  /** 这一帧要不要画（要画时同时记下签名与时刻）。now = performance.now()。 */
  shouldDraw(signature: string, now: number): boolean {
    if (signature === this.lastSignature && now - this.lastDrawAt < this.maxIdleMs) return false;
    this.lastSignature = signature;
    this.lastDrawAt = now;
    return true;
  }

  /** 下一帧无条件重画。 */
  invalidate(): void {
    this.lastSignature = null;
  }
}
