import type { MapsetBeatmapIssue } from '../../editor/beatmap/mapsetToolsTypes';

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

export type MascotDesktopQuickActionKind =
  | 'open-songs'
  | 'open-skins'
  | 'open-hitsound'
  | 'open-saved'
  | 'check-update'
  | 'open-settings'
  | 'open-beatmaps';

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

export interface MascotEditorBridgeAdapter {
  readLiveState: () => MascotEditorBridgeState;
  subscribeState: (listener: (next: MascotEditorBridgeState) => void) => () => void;
  subscribeSoundEvent: (listener: (event: MascotSoundEvent) => void) => () => void;
  jumpToIssue: (ms: number, objectId?: string) => boolean;
  openHelp: () => boolean;
  openMapsetTools?: () => boolean;
}
