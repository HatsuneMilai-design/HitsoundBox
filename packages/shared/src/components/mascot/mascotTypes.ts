import type {
  MascotClarificationRequest,
  MascotEditApplyResult,
  MascotEditPreview,
  MascotEditProposal,
  MascotEditRollbackToken,
} from '../../editor/beatmap/mascotEditTypes';

export type MascotMood = 'normal' | 'happy' | 'shy' | 'speechless';

export type MascotViewName =
  | 'library'
  | 'profile'
  | 'user'
  | 'admin'
  | 'editor'
  | 'changelog'
  | 'workshop'
  | 'modqueue'
  | 'download'
  | 'beatmaps'
  | 'settings';

export interface MascotHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface MascotPlayableSound {
  filename: string;
  path: string;
  category: string;
  format: string;
  libraryId: number;
  libraryName: string;
  official: boolean;
  ownerName: string;
  entryKey: string;
  streamUrl: string;
  url: string;
}

export interface MascotChatStageEvent {
  stage: string;
  label: string;
}

export interface MascotChatContext {
  message: string;
  history: MascotHistoryMessage[];
  currentView?: string;
  editorContext?: {
    summary?: string;
    currentDifficulty?: string;
    switchedFromDifficulty?: string;
    mapset?: unknown;
  };
  visitContext?: {
    absenceDays?: number | null;
    localHour?: number | null;
  };
  platform?: 'web' | 'desktop';
  desktopContext?: {
    appVersion?: string | null;
    hasSongsFolder?: boolean;
    hasSkinsFolder?: boolean;
    cachedSoundCount?: number;
    activeSkinName?: string | null;
    online?: boolean;
  };
}

export interface MascotChatResponse {
  reply: string;
  mood: MascotMood;
  sounds?: MascotPlayableSound[];
  clarification?: MascotClarificationRequest;
  editProposal?: MascotEditProposal;
}

export type MascotBeatmapIssueKind =
  | 'overlapping-green-lines'
  | 'offscreen-objects'
  | 'overlapping-objects'
  | 'missing-red-line'
  | 'unsnapped-objects';

export interface MascotBeatmapIssue {
  kind: MascotBeatmapIssueKind;
  signature: string;
  count: number;
  firstTimeMs: number;
  firstObjectId?: string;
  summary: string;
}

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

export interface MascotEditorBridgeAdapter {
  readContextKey: () => string | null;
  readProjectSaveKey: () => string | null;
  inspectCurrentSnap: (divisors?: number[]) => {
    totalIssues: number;
    samples: Array<{ timeMs: number; timestamp: string; partLabel: string; offsetMs: number }>;
  } | null;
  readLiveState: () => MascotEditorBridgeState;
  subscribeState: (listener: (next: MascotEditorBridgeState) => void) => () => void;
  subscribeSoundEvent: (listener: (event: MascotSoundEvent) => void) => () => void;
  jumpToIssue: (ms: number, objectId?: string) => boolean;
  openHelp: () => boolean;
  openAddSample: (entryKey: string, entryName: string) => boolean;
  openMapsetTools?: () => boolean;
  readMapsetSnapshot: (query?: string) => Promise<unknown | null>;
  previewEdit: (proposal: MascotEditProposal) => Promise<MascotEditPreview | null>;
  applyEdit: (proposal: MascotEditProposal) => Promise<MascotEditApplyResult>;
  rollbackEdit: (token: MascotEditRollbackToken) => Promise<{ ok: boolean; message: string }>;
  clearGeometryPreview: (proposalId?: string) => void;
  switchToObjectsMode: () => boolean;
  triggerSave: (expectedProjectKey?: string) => Promise<boolean>;
}
