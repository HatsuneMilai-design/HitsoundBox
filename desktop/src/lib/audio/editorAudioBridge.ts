// 全局音量 HUD 与编辑器音频状态的轻量桥接（零 React 依赖，兼容 useSyncExternalStore）。
//
// - 主音量单一真相源 = useStore.volume（本模块不重复存 master，仅持久化 music / effect）；
// - 编辑器加载/播放/暂停状态通过 registerEditorTransport 同步给全局胶囊音量条，
//   供桌面端在非编辑器页左侧显示「播放 / 暂停」按钮。

import { loadVolumes, saveVolumes } from '@/editor/volume/volumeModel';

export interface EditorAudioSnapshot {
  readonly music: number;
  readonly effect: number;
  readonly hasTrack: boolean;
  readonly playing: boolean;
}

export interface EditorTransportControl {
  hasTrack: boolean;
  playing: boolean;
  togglePlay: () => void;
  pause: () => void;
}

const clamp01 = (v: number) => +Math.min(1, Math.max(0, Math.round(v * 100) / 100)).toFixed(2);

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

const NULL_STORAGE = { getItem: () => null, setItem: () => {} };

const initial = loadVolumes(safeStorage() ?? NULL_STORAGE);

let snapshot: EditorAudioSnapshot = {
  music: initial.music,
  effect: initial.effect,
  hasTrack: false,
  playing: false,
};

let transport: EditorTransportControl | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function scheduleSave(masterForCompat = 1): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveVolumes(safeStorage() ?? NULL_STORAGE, {
      master: clamp01(masterForCompat),
      music: snapshot.music,
      effect: snapshot.effect,
    });
  }, 250);
}

export function getEditorAudioSnapshot(): EditorAudioSnapshot {
  return snapshot;
}

export function subscribeEditorAudio(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setEditorMusicVolume(volume: number, masterForCompat = 1): void {
  const next = clamp01(volume);
  if (next === snapshot.music) return;
  snapshot = { ...snapshot, music: next };
  scheduleSave(masterForCompat);
  emit();
}

export function setEditorEffectVolume(volume: number, masterForCompat = 1): void {
  const next = clamp01(volume);
  if (next === snapshot.effect) return;
  snapshot = { ...snapshot, effect: next };
  scheduleSave(masterForCompat);
  emit();
}

export function registerEditorTransport(ctrl: EditorTransportControl | null): void {
  transport = ctrl;
  const hasTrack = ctrl?.hasTrack ?? false;
  const playing = ctrl?.playing ?? false;
  if (snapshot.hasTrack === hasTrack && snapshot.playing === playing) return;
  snapshot = { ...snapshot, hasTrack, playing };
  emit();
}

export function updateEditorTransportState(state: { hasTrack: boolean; playing: boolean }): void {
  if (transport) {
    transport.hasTrack = state.hasTrack;
    transport.playing = state.playing;
  }
  if (snapshot.hasTrack === state.hasTrack && snapshot.playing === state.playing) return;
  snapshot = { ...snapshot, hasTrack: state.hasTrack, playing: state.playing };
  emit();
}

export function toggleEditorPlayback(): void {
  transport?.togglePlay();
}

export function pauseEditorPlayback(): void {
  transport?.pause();
}
