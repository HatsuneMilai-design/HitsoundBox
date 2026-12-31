import type { MapsetBeatmapIssue } from '../editor/beatmap/mapsetToolsTypes';

export interface MascotSoundEvent {
  name: string;
  category?: string;
  action: 'audition' | 'bind' | 'add' | 'addition' | 'bank';
}

export interface MascotEditorBridgeState {
  active: boolean;
  beatmapKey: string;
  difficultyId: string;
  difficultyVersion: string;
  issues: readonly MapsetBeatmapIssue[];
}

interface EditorMascotControls {
  seekToTime: (ms: number, objectId?: string) => void;
  openHelp: () => void;
  openMapsetTools?: () => void;
  getLiveState?: () => MascotEditorBridgeState;
}

const INITIAL_STATE: MascotEditorBridgeState = {
  active: false,
  beatmapKey: '',
  difficultyId: '',
  difficultyVersion: '',
  issues: [],
};

let state: MascotEditorBridgeState = INITIAL_STATE;
let controls: EditorMascotControls | null = null;
const stateListeners = new Set<(next: MascotEditorBridgeState) => void>();
const soundListeners = new Set<(event: MascotSoundEvent) => void>();

export function getEditorMascotState(): MascotEditorBridgeState {
  return state;
}

export function readLiveEditorMascotState(): MascotEditorBridgeState {
  if (controls?.getLiveState) {
    try {
      return controls.getLiveState();
    } catch {
      return state;
    }
  }
  return state;
}

export function publishEditorMascotState(next: MascotEditorBridgeState): void {
  state = next;
  for (const listener of stateListeners) listener(state);
}

export function subscribeEditorMascotState(listener: (next: MascotEditorBridgeState) => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

export function registerEditorMascotControls(next: EditorMascotControls | null): void {
  controls = next;
}

export function jumpEditorToMascotIssue(ms: number, objectId?: string): boolean {
  if (!controls) return false;
  controls.seekToTime(ms, objectId);
  return true;
}

export function openEditorHelpFromMascot(): boolean {
  if (!controls) return false;
  controls.openHelp();
  return true;
}

export function openEditorMapsetToolsFromMascot(): boolean {
  if (!controls?.openMapsetTools) return false;
  controls.openMapsetTools();
  return true;
}

export function emitMascotSoundEvent(event: MascotSoundEvent): void {
  for (const listener of soundListeners) listener(event);
}

export function subscribeMascotSoundEvent(listener: (event: MascotSoundEvent) => void): () => void {
  soundListeners.add(listener);
  return () => soundListeners.delete(listener);
}
