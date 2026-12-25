import type { MascotBeatmapIssue } from '@/editor/beatmap/mascotInspector';
import type { MascotEditorMapsetContext } from '@/editor/beatmap/mascotMapsetReader';
import type {
  MascotEditApplyResult,
  MascotEditPreview,
  MascotEditProposal,
  MascotEditRollbackToken,
} from '@/editor/beatmap/mascotEditTypes';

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
  issues: readonly MascotBeatmapIssue[];
}

interface EditorMascotControls {
  seekToTime: (ms: number, objectId?: string) => void;
  openHelp: () => void;
  openAddSample: (entryKey: string, entryName: string) => void;
  openMapsetTools?: () => void;
  readMapsetSnapshot?: (query?: string) => Promise<MascotEditorMapsetContext | null>;
  getContextKey?: () => string;
  getProjectSaveKey?: () => string;
  getLiveState?: () => MascotEditorBridgeState;
  inspectCurrentSnap?: (divisors?: number[]) => { totalIssues: number; samples: Array<{ timeMs: number; timestamp: string; partLabel: string; offsetMs: number }> } | null;
  previewEditProposal?: (proposal: MascotEditProposal) => Promise<MascotEditPreview>;
  applyEditProposal?: (proposal: MascotEditProposal) => Promise<MascotEditApplyResult>;
  rollbackEdit?: (token: MascotEditRollbackToken) => Promise<{ ok: boolean; message: string }>;
  clearGeometryPreview?: (proposalId?: string) => void;
  switchToObjectsMode?: () => boolean;
  triggerSave?: (expectedProjectKey?: string) => Promise<boolean>;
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

export function readEditorMascotContextKey(): string | null { try { return controls?.getContextKey?.() ?? null; } catch { return null; } }

export function readEditorProjectSaveKey(): string | null {
  try {
    return controls?.getProjectSaveKey?.() ?? null;
  } catch {
    return null;
  }
}

export function inspectEditorCurrentSnapForMascot(divisors?: number[]) {
  try {
    return controls?.inspectCurrentSnap?.(divisors) ?? null;
  } catch {
    return null;
  }
}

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

export function openEditorAddSampleFromMascot(entryKey: string, entryName: string): boolean {
  if (!controls) return false;
  controls.openAddSample(entryKey, entryName);
  return true;
}

export function openEditorMapsetToolsFromMascot(): boolean {
  if (!controls?.openMapsetTools) return false;
  controls.openMapsetTools();
  return true;
}

export async function readEditorMapsetSnapshotForMascot(query?: string): Promise<MascotEditorMapsetContext | null> {
  if (!controls?.readMapsetSnapshot) return null;
  try {
    return await controls.readMapsetSnapshot(query);
  } catch {
    return null;
  }
}

export async function previewEditorMascotEdit(proposal: MascotEditProposal): Promise<MascotEditPreview | null> {
  if (!controls?.previewEditProposal) return null;
  try {
    return await controls.previewEditProposal(proposal);
  } catch {
    return null;
  }
}

export async function applyEditorMascotEdit(proposal: MascotEditProposal): Promise<MascotEditApplyResult> {
  if (!controls?.applyEditProposal) {
    return { ok: false, error: '当前页面未连接编辑器，请先打开编辑器后再试。' };
  }
  try {
    return await controls.applyEditProposal(proposal);
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : '应用修改失败' };
  }
}

export async function rollbackEditorMascotEdit(token: MascotEditRollbackToken): Promise<{ ok: boolean; message: string }> {
  if (!controls?.rollbackEdit) {
    return { ok: false, message: '编辑器已卸载，无法撤销该次修改。' };
  }
  try {
    return await controls.rollbackEdit(token);
  } catch (err: unknown) {
    return { ok: false, message: err instanceof Error ? err.message : '撤销修改失败' };
  }
}

export function clearEditorMascotGeometryPreview(proposalId?: string): void {
  try {
    controls?.clearGeometryPreview?.(proposalId);
  } catch {
    /* ignore */
  }
}

export function switchEditorToObjectsModeFromMascot(): boolean {
  if (!controls?.switchToObjectsMode) return false;
  try {
    return controls.switchToObjectsMode();
  } catch {
    return false;
  }
}

export async function triggerEditorSaveFromMascot(expectedProjectKey?: string): Promise<boolean> {
  if (!controls?.triggerSave) return false;
  try {
    return await controls.triggerSave(expectedProjectKey);
  } catch {
    return false;
  }
}

export function emitMascotSoundEvent(event: MascotSoundEvent): void {
  for (const listener of soundListeners) listener(event);
}

export function subscribeMascotSoundEvent(listener: (event: MascotSoundEvent) => void): () => void {
  soundListeners.add(listener);
  return () => soundListeners.delete(listener);
}
