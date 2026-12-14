/**
 * 谱面预览音频（模块级单例 <audio>，b.ppy.sh 直链，不经 Web Audio）。
 * 从 BeatmapCard.tsx 抽出：react-refresh 要求组件文件只导出组件；
 * 独立模块也让 EditorView 能在进入编辑器时互斥停掉预览（防与编辑器 Web Audio 双输出叠加）。
 */
import type { BeatmapRecommendation } from '@/types';
import { useStore } from '@/store';
import { claimAudition, releaseAudition } from '@/lib/audio/auditionGate';
import { musicDucking } from '@/lib/audio/musicDucking';

let sharedAudio: HTMLAudioElement | null = null;
export type BeatmapPreviewKey = number | string;
let currentId: BeatmapPreviewKey | null = null;
// 替换 src / 暂停都会异步拒绝旧 play()。只允许当前一轮播放更新状态。
let playbackVersion = 0;
let activeClear: (() => void) | null = null;
const listeners = new Set<() => void>();
function notify() {
  listeners.forEach((f) => f());
}

/** 订阅预览状态变化（播放中 id 变化时触发）。返回解绑函数。 */
export function subscribeBeatmapPreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 当前预览中的卡片标识：推荐/收藏保留数字，官网作品使用独立字符串空间。 */
export function beatmapPreviewId(): BeatmapPreviewKey | null {
  return currentId;
}

/** 播放/暂停切换（同一 id 再点 = 停止；同时只播一个预览）。 */
export function toggleBeatmapPreview(rec: BeatmapRecommendation, key: BeatmapPreviewKey = rec.id): void {
  if (!sharedAudio) {
    sharedAudio = new Audio();
    sharedAudio.preload = 'none';
    // 跟随顶栏音量 / 静音（原先恒为满音量，2026-10-11 交互审查）。
    sharedAudio.volume = useStore.getState().volume;
    useStore.subscribe((s) => {
      if (sharedAudio && sharedAudio.volume !== s.volume) sharedAudio.volume = s.volume;
    });
    const onFinished = () => {
      activeClear?.();
    };
    sharedAudio.addEventListener('ended', onFinished);
    sharedAudio.addEventListener('error', onFinished);
  }
  if (currentId === key) {
    playbackVersion++;
    activeClear = null;
    sharedAudio.pause();
    currentId = null;
    releaseAudition('beatmap-preview');
    notify();
    return;
  }
  if (!rec.preview_url) return;
  // 与音效卡片 / 搜索结果试听互斥（2026-10-11 交互审查）；同时暂停后台编辑器音乐防双歌重叠。
  musicDucking.pauseBackgroundMusic();
  claimAudition('beatmap-preview', stopBeatmapPreview);
  const version = ++playbackVersion;
  const clearIfCurrent = () => {
    if (version !== playbackVersion) return;
    playbackVersion++;
    activeClear = null;
    currentId = null;
    releaseAudition('beatmap-preview');
    notify();
  };
  activeClear = clearIfCurrent;
  sharedAudio.src = rec.preview_url;
  currentId = key;
  notify();
  void sharedAudio.play().catch(clearIfCurrent);
}

/**
 * 停止当前预览（页面切换互斥用：进入编辑器时调用——sharedAudio 是模块级单例，
 * 组件卸载不会自动暂停，否则会与编辑器 Web Audio 双输出叠加）。
 */
export function stopBeatmapPreview(): void {
  if (!sharedAudio || currentId === null) return;
  playbackVersion++;
  activeClear = null;
  sharedAudio.pause();
  currentId = null;
  releaseAudition('beatmap-preview');
  notify();
}
