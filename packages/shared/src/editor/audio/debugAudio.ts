// DEV-only 音频图 instrumentation（爆音排查 Phase 1，用户 §十五 硬要求）。
// 目标：播放时断言「track source 活跃 = 1、AudioContext = 1」；任何计数异常增长
// 直接定位创建点（双重输出/重复 source/多 context/多限幅总线一目了然）。
// 生产构建（import.meta.env.DEV = false）全部调用为 no-op，零开销。
// 读取途径：编辑器顶栏调试行（editor-debug）+ window.__osuAudioDebug.snapshot()；
// 异常（多活跃 track source、多 context、多限幅总线）同时 console.warn 留证据。

export interface AudioDebugSnapshot {
  /** getSharedAudioContext 真实创建次数（期望 1）。 */
  contextsCreated: number;
  /** 最近观测到的 context.state。 */
  contextState: string;
  /** 存活 TrackPlayer 实例数（构造 − dispose）。 */
  trackPlayersAlive: number;
  /** AudioClock 构造次数（随 TrackPlayer）。 */
  audioClocksCreated: number;
  /** 歌曲 BufferSource 累计启动次数。 */
  trackSourcesStarted: number;
  /** 歌曲 BufferSource 当前活跃数（播放中期望恒为 1）。 */
  trackSourcesActive: number;
  /** 样本 BufferSource 累计启动次数。 */
  sampleSourcesStarted: number;
  /** 样本 BufferSource 当前活跃数（≤ voice 上限 32）。 */
  sampleSourcesActive: number;
  /** sliderslide 循环声道：累计启动次数 / 当前活跃数（slideLoop.ts）。 */
  slideLoopsStarted: number;
  slideLoopsActive: number;
  /** 主限幅总线真实创建次数（每 context 期望 1）。 */
  masterBusesCreated: number;
  /** 样本预增益总线创建次数（每 SampleCache 期望 1）。 */
  sampleBusesCreated: number;
  /** scheduler.update() 累计调用次数。 */
  schedulerUpdates: number;
  /** scheduler 高水位游标（ms；双驱动幂等断言用）。 */
  schedulerCursor: number;
  /** scheduler 侦测到的重复排程数（同一事件上一 voice 存活期内再次发声 = 叠层；期望恒 0）。 */
  schedulerDuplicates: number;
  /** 歌曲主 gain 最近设定值（0–1）。 */
  trackGain: number;
  /** 样本预增益总线 gain（SAMPLE_BUS_GAIN）。 */
  sampleBusGain: number;
  /** playbackRate 设定次数与最近值（0.25–2；0/NaN/负数 = 异常）。 */
  playbackRateSets: number;
  playbackRateLast: number;
  /** 变速路由（最近 createSource 决策）：off=rate 1 直通 / stretch=不变调 / fallback=变调回退。 */
  timeStretchMode: string;
  /** stretch worklet 状态（idle/preparing/ready/failed；timeStretch.ts）。 */
  timeStretchState: string;
  /** stretch 句柄累计启动次数 / 变调回退累计次数。 */
  stretchStarts: number;
  fallbackStarts: number;
  /** 播放按钮 click 事件数 / togglePlay 调用数（双触发排查；应恒等）。 */
  playToggleClicks: number;
  playToggleCalls: number;
  /** 最近一次 click 的 event.timeStamp（50ms 内重复 click 会 console.warn）。 */
  playToggleLastTs: number;
}

const ENABLED = import.meta.env.DEV;

// 诊断数据本身也必须在编译时排除；仅把计数调用变成 no-op 仍会残留快照／复位数据。
const c: AudioDebugSnapshot = ENABLED ? {
  contextsCreated: 0,
  contextState: '-',
  trackPlayersAlive: 0,
  audioClocksCreated: 0,
  trackSourcesStarted: 0,
  trackSourcesActive: 0,
  sampleSourcesStarted: 0,
  sampleSourcesActive: 0,
  slideLoopsStarted: 0,
  slideLoopsActive: 0,
  masterBusesCreated: 0,
  sampleBusesCreated: 0,
  schedulerUpdates: 0,
  schedulerCursor: 0,
  schedulerDuplicates: 0,
  trackGain: 1,
  sampleBusGain: 0,
  playbackRateSets: 0,
  playbackRateLast: 1,
  timeStretchMode: 'off',
  timeStretchState: 'idle',
  stretchStarts: 0,
  fallbackStarts: 0,
  playToggleClicks: 0,
  playToggleCalls: 0,
  playToggleLastTs: 0,
} : {} as AudioDebugSnapshot;

function warn(msg: string): void {
  if (!ENABLED) return;
  // 异常即证据：控制台留快照，配合调试行可定位创建点。
  console.warn(`[audioDebug] ${msg}`, { ...c });
}

export const audioDebug = {
  contextCreated(state: string): void {
    if (!ENABLED) return;
    c.contextsCreated++;
    c.contextState = state;
    if (c.contextsCreated > 1) warn(`AudioContext 已创建 ${c.contextsCreated} 个（期望 1）`);
  },
  contextState(state: string): void {
    if (!ENABLED) return;
    c.contextState = state;
  },
  trackPlayerCreated(): void {
    if (!ENABLED) return;
    c.trackPlayersAlive++;
    if (c.trackPlayersAlive > 1) warn(`TrackPlayer 存活 ${c.trackPlayersAlive} 个（期望 1）`);
  },
  trackPlayerDisposed(): void {
    if (!ENABLED) return;
    c.trackPlayersAlive = Math.max(0, c.trackPlayersAlive - 1);
  },
  audioClockCreated(): void {
    if (!ENABLED) return;
    c.audioClocksCreated++;
  },
  trackSourceStarted(): void {
    if (!ENABLED) return;
    c.trackSourcesStarted++;
    c.trackSourcesActive++;
    if (c.trackSourcesActive > 1) {
      warn(`歌曲 source 同时活跃 ${c.trackSourcesActive} 个（相位叠加失真 = 爆音机理）`);
    }
  },
  trackSourceStopped(): void {
    if (!ENABLED) return;
    c.trackSourcesActive = Math.max(0, c.trackSourcesActive - 1);
  },
  sampleSourceStarted(): void {
    if (!ENABLED) return;
    c.sampleSourcesStarted++;
    c.sampleSourcesActive++;
  },
  sampleSourceStopped(): void {
    if (!ENABLED) return;
    c.sampleSourcesActive = Math.max(0, c.sampleSourcesActive - 1);
  },
  slideLoopStarted(): void {
    if (!ENABLED) return;
    c.slideLoopsStarted++;
    c.slideLoopsActive++;
  },
  slideLoopStopped(): void {
    if (!ENABLED) return;
    c.slideLoopsActive = Math.max(0, c.slideLoopsActive - 1);
  },
  masterBusCreated(): void {
    if (!ENABLED) return;
    c.masterBusesCreated++;
    if (c.masterBusesCreated > 1) warn(`主限幅总线已创建 ${c.masterBusesCreated} 个（期望 1）`);
  },
  sampleBusCreated(gain: number): void {
    if (!ENABLED) return;
    c.sampleBusesCreated++;
    c.sampleBusGain = gain;
  },
  schedulerUpdate(cursor: number): void {
    if (!ENABLED) return;
    c.schedulerUpdates++;
    c.schedulerCursor = cursor;
  },
  /** 重复排程（叠层）侦测：同事件上一 voice 存活期内再次发声；期望永不触发。 */
  schedulerDuplicate(key: string): void {
    if (!ENABLED) return;
    c.schedulerDuplicates++;
    warn(`同一音效事件重复排程（叠播多层）：${key}（累计 ${c.schedulerDuplicates}）`);
  },
  /** 播放按钮 click 事件计数（双击/双触发排查；时间戳留证据）。 */
  playToggleClick(timeStamp: number): void {
    if (!ENABLED) return;
    c.playToggleClicks++;
    if (c.playToggleLastTs > 0 && timeStamp - c.playToggleLastTs < 50) {
      warn(`播放按钮 50ms 内重复 click（Δ=${(timeStamp - c.playToggleLastTs).toFixed(1)}ms）`);
    }
    c.playToggleLastTs = timeStamp;
  },
  /** togglePlay 实际调用计数（与 click 计数应恒等）。 */
  playToggleCall(): void {
    if (!ENABLED) return;
    c.playToggleCalls++;
  },
  trackGainSet(v: number): void {
    if (!ENABLED) return;
    c.trackGain = v;
  },
  playbackRateSet(v: number): void {
    if (!ENABLED) return;
    c.playbackRateSets++;
    c.playbackRateLast = v;
    if (!Number.isFinite(v) || v <= 0) warn(`playbackRate 异常：${v}`);
  },
  /** 变速路由决策（createSource）：off=直通 / stretch=不变调 / fallback=变调回退。 */
  timeStretchRoute(mode: 'off' | 'stretch' | 'fallback'): void {
    if (!ENABLED) return;
    c.timeStretchMode = mode;
    if (mode === 'stretch') c.stretchStarts++;
    if (mode === 'fallback') c.fallbackStarts++;
  },
  timeStretchStateSet(state: string): void {
    if (!ENABLED) return;
    c.timeStretchState = state;
  },
  ...(ENABLED ? {
    snapshot(): AudioDebugSnapshot {
      return { ...c };
    },
    reset(): void {
      c.contextsCreated = 0;
      c.contextState = '-';
      c.trackPlayersAlive = 0;
      c.audioClocksCreated = 0;
      c.trackSourcesStarted = 0;
      c.trackSourcesActive = 0;
      c.sampleSourcesStarted = 0;
      c.sampleSourcesActive = 0;
      c.slideLoopsStarted = 0;
      c.slideLoopsActive = 0;
      c.masterBusesCreated = 0;
      c.sampleBusesCreated = 0;
      c.schedulerUpdates = 0;
      c.schedulerCursor = 0;
      c.schedulerDuplicates = 0;
      c.trackGain = 1;
      c.sampleBusGain = 0;
      c.playbackRateSets = 0;
      c.playbackRateLast = 1;
      c.timeStretchMode = 'off';
      c.timeStretchState = 'idle';
      c.stretchStarts = 0;
      c.fallbackStarts = 0;
      c.playToggleClicks = 0;
      c.playToggleCalls = 0;
      c.playToggleLastTs = 0;
    },
  } : {}),
};

if (ENABLED && typeof window !== 'undefined') {
  (window as unknown as { __osuAudioDebug?: unknown }).__osuAudioDebug = {
    snapshot: () => audioDebug.snapshot?.(),
    reset: () => audioDebug.reset?.(),
  };
}
