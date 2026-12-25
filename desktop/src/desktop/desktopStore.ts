import { create } from 'zustand';
import {
  DEFAULT_CLIENT_SETTINGS,
  type AuthStateSnapshot,
  type BeatmapSetGroup,
  type LocalBeatmapDifficulty,
  type BootstrapInfo,
  type ClientSettings,
} from './tauriApi';

function normalizeSettings(settings: ClientSettings): ClientSettings {
  return { ...settings, updateNotifications: settings.updateNotifications ?? DEFAULT_CLIENT_SETTINGS.updateNotifications };
}

export type BeatmapSortKey =
  | 'title'
  | 'artist'
  | 'creator'
  | 'bpm'
  | 'length'
  | 'stars'
  | 'added'
  | 'modified';

export type BeatmapLibrarySource = 'songs' | 'saved';

export interface BeatmapLibraryPrefs {
  source: BeatmapLibrarySource;
  modeFilter: number;
  statusFilter: number;
  sortBy: BeatmapSortKey;
  myMapsOnly?: boolean;
}

const BEATMAP_PREFS_STORAGE_KEY = 'hsb.localBeatmapLibrary.prefs.v1';
const VALID_MODE_FILTERS = new Set([-1, 0, 1, 2, 3]);
const VALID_STATUS_FILTERS = new Set([0, 1, 2, 3, 4, 5, 6, 7]);
const VALID_SORT_KEYS = new Set<BeatmapSortKey>([
  'title',
  'artist',
  'creator',
  'bpm',
  'length',
  'stars',
  'added',
  'modified',
]);

export const DEFAULT_BEATMAP_PREFS: BeatmapLibraryPrefs = {
  source: 'songs',
  modeFilter: -1,
  statusFilter: 0,
  sortBy: 'title',
  myMapsOnly: false,
};

export function loadBeatmapLibraryPrefs(storage?: Pick<Storage, 'getItem'>): BeatmapLibraryPrefs {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return { ...DEFAULT_BEATMAP_PREFS };
    const raw = store.getItem(BEATMAP_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BEATMAP_PREFS };
    const parsed = JSON.parse(raw) as Partial<BeatmapLibraryPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_BEATMAP_PREFS };
    return {
      source:
        parsed.source === 'songs' || parsed.source === 'saved'
          ? parsed.source
          : DEFAULT_BEATMAP_PREFS.source,
      modeFilter:
        typeof parsed.modeFilter === 'number' && VALID_MODE_FILTERS.has(parsed.modeFilter)
          ? parsed.modeFilter
          : DEFAULT_BEATMAP_PREFS.modeFilter,
      statusFilter:
        typeof parsed.statusFilter === 'number' && VALID_STATUS_FILTERS.has(parsed.statusFilter)
          ? parsed.statusFilter
          : DEFAULT_BEATMAP_PREFS.statusFilter,
      sortBy:
        typeof parsed.sortBy === 'string' && VALID_SORT_KEYS.has(parsed.sortBy as BeatmapSortKey)
          ? (parsed.sortBy as BeatmapSortKey)
          : DEFAULT_BEATMAP_PREFS.sortBy,
      myMapsOnly: parsed.myMapsOnly === true,
    };
  } catch {
    return { ...DEFAULT_BEATMAP_PREFS };
  }
}

export function saveBeatmapLibraryPrefs(
  prefs: BeatmapLibraryPrefs,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return;
    store.setItem(BEATMAP_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage quota / private mode errors */
  }
}

export interface DesktopState {
  ready: boolean;
  bootstrap: BootstrapInfo | null;
  settings: ClientSettings;
  auth: AuthStateSnapshot;
  sidebarExpanded: boolean;
  loginModalOpen: boolean;
  shortcutsModalOpen: boolean;
  editorDirty: boolean;
  editorRevision: number;
  unreadCount: number;
  isFullscreen: boolean;
  isMaximized: boolean;
  windowFocused: boolean;

  // Cached paginated Local Beatmap Library state (survives tab switches cleanly)
  beatmapSource: BeatmapLibrarySource;
  beatmapFolderGeneration: number;
  beatmapSets: BeatmapSetGroup[];
  beatmapTotalSets: number;
  beatmapTotalDiffs: number;
  beatmapRevision: number;
  beatmapSyncedFolder: string;
  beatmapSyncedSaveRevision: number;
  beatmapFilterSignature: string;
  beatmapScanning: boolean;
  beatmapSilentSyncing: boolean;
  beatmapScannedCount: number;
  beatmapSkipped: number;
  beatmapDbReady: boolean;
  beatmapLastFolder: string;
  beatmapError: string | null;
  beatmapQueryText: string;
  beatmapModeFilter: number;
  beatmapStatusFilter: number;
  beatmapSortBy: BeatmapSortKey;
  beatmapMyMapsOnly: boolean;
  beatmapExpandedSets: string[];
  beatmapSelectedSetKey: string | null;
  beatmapSelectedDiffPath: string | null;
  beatmapSelectedDetail: { snapshot: string; value: LocalBeatmapDifficulty } | null;

  setBootstrap: (info: BootstrapInfo) => void;
  setSettings: (settings: ClientSettings) => void;
  setAuth: (auth: AuthStateSnapshot) => void;
  setSidebarExpanded: (expanded: boolean) => void;
  setLoginModalOpen: (open: boolean) => void;
  setShortcutsModalOpen: (open: boolean) => void;
  setEditorDirty: (dirty: boolean) => void;
  setUnreadCount: (count: number) => void;
  setWindowState: (patch: Partial<Pick<DesktopState, 'isFullscreen' | 'isMaximized' | 'windowFocused'>>) => void;
  setBeatmapSource: (source: BeatmapLibrarySource) => void;
  setBeatmapState: (
    patch: Partial<
      Pick<
        DesktopState,
        | 'beatmapSets'
        | 'beatmapTotalSets'
        | 'beatmapTotalDiffs'
        | 'beatmapRevision'
        | 'beatmapSyncedFolder'
        | 'beatmapSyncedSaveRevision'
        | 'beatmapFilterSignature'
        | 'beatmapScanning'
        | 'beatmapSilentSyncing'
        | 'beatmapScannedCount'
        | 'beatmapSkipped'
        | 'beatmapDbReady'
        | 'beatmapLastFolder'
        | 'beatmapError'
        | 'beatmapQueryText'
        | 'beatmapModeFilter'
        | 'beatmapStatusFilter'
        | 'beatmapSortBy'
        | 'beatmapMyMapsOnly'
        | 'beatmapExpandedSets'
        | 'beatmapSelectedSetKey'
        | 'beatmapSelectedDiffPath'
        | 'beatmapSelectedDetail'
      >
    >,
  ) => void;
  appendBeatmapPage: (
    sets: BeatmapSetGroup[],
    totalSets: number,
    totalDiffs: number,
    revision: number,
    dbReady: boolean,
  ) => void;
}

const emptyBeatmapLibrary = () => ({
  beatmapSets: [],
  beatmapTotalSets: 0,
  beatmapTotalDiffs: 0,
  beatmapRevision: 0,
  beatmapSyncedFolder: '',
  beatmapSyncedSaveRevision: 0,
  beatmapFilterSignature: '',
  beatmapScanning: false,
  beatmapSilentSyncing: false,
  beatmapScannedCount: 0,
  beatmapSkipped: 0,
  beatmapDbReady: false,
  beatmapLastFolder: '',
  beatmapError: null,
  beatmapExpandedSets: [],
  beatmapSelectedSetKey: null,
  beatmapSelectedDiffPath: null,
  beatmapSelectedDetail: null,
});

const initialBeatmapPrefs = loadBeatmapLibraryPrefs();

export const useDesktopStore = create<DesktopState>()((set) => ({
  ready: false,
  bootstrap: null,
  settings: DEFAULT_CLIENT_SETTINGS,
  auth: {
    signedIn: false,
    user: null,
    generation: 1,
    online: true,
  },
  sidebarExpanded: false,
  loginModalOpen: false,
  shortcutsModalOpen: false,
  editorDirty: false,
  editorRevision: 0,
  unreadCount: 0,
  isFullscreen: false,
  isMaximized: false,
  windowFocused: true,

  beatmapSource: initialBeatmapPrefs.source,
  beatmapFolderGeneration: 0,
  ...emptyBeatmapLibrary(),
  beatmapQueryText: '',
  beatmapModeFilter: initialBeatmapPrefs.modeFilter,
  beatmapStatusFilter: initialBeatmapPrefs.statusFilter,
  beatmapSortBy: initialBeatmapPrefs.sortBy,
  beatmapMyMapsOnly: Boolean(initialBeatmapPrefs.myMapsOnly),

  setBootstrap: (info) => set((s) => {
    const settings = normalizeSettings(info.settings);
    const auth = info.auth.generation >= s.auth.generation ? info.auth : s.auth;
    return { ready: true, bootstrap: { ...info, settings }, settings, auth };
  }),
  setSettings: (settings) => set((s) => {
    const folderChanged =
      (s.beatmapSource === 'songs' && s.settings.localSongsFolder !== settings.localSongsFolder) ||
      (s.beatmapSource === 'saved' && s.settings.localSavedSongsFolder !== settings.localSavedSongsFolder);
    return {
      ...(folderChanged ? { ...emptyBeatmapLibrary(), beatmapFolderGeneration: s.beatmapFolderGeneration + 1 } : {}),
      settings: normalizeSettings(settings),
    };
  }),
  setAuth: (auth) => set((s) => (auth.generation < s.auth.generation ? s : { auth })),
  setSidebarExpanded: (sidebarExpanded) => set({ sidebarExpanded }),
  setLoginModalOpen: (loginModalOpen) => set({ loginModalOpen }),
  setShortcutsModalOpen: (shortcutsModalOpen) => set({ shortcutsModalOpen }),
  // Remember even a clean -> dirty -> clean transition while the workshop is saving.
  setEditorDirty: (editorDirty) => set((state) => state.editorDirty === editorDirty
    ? state
    : { editorDirty, editorRevision: state.editorRevision + 1 }),
  setUnreadCount: (unreadCount) => set({ unreadCount: Math.max(0, unreadCount) }),
  setWindowState: (patch) => set(patch),
  setBeatmapSource: (source) =>
    set((s) => {
      if (s.beatmapSource === source) return s;
      saveBeatmapLibraryPrefs({
        source,
        modeFilter: s.beatmapModeFilter,
        statusFilter: s.beatmapStatusFilter,
        sortBy: s.beatmapSortBy,
        myMapsOnly: s.beatmapMyMapsOnly,
      });
      return {
        beatmapSource: source,
        beatmapQueryText: '',
        ...emptyBeatmapLibrary(),
        beatmapFolderGeneration: s.beatmapFolderGeneration + 1,
      };
    }),
  setBeatmapState: (patch) =>
    set((s) => {
      const nextMode = patch.beatmapModeFilter ?? s.beatmapModeFilter;
      const nextStatus = patch.beatmapStatusFilter ?? s.beatmapStatusFilter;
      const nextSort = patch.beatmapSortBy ?? s.beatmapSortBy;
      const nextMyMapsOnly = patch.beatmapMyMapsOnly ?? s.beatmapMyMapsOnly;
      if (
        patch.beatmapModeFilter !== undefined ||
        patch.beatmapStatusFilter !== undefined ||
        patch.beatmapSortBy !== undefined ||
        patch.beatmapMyMapsOnly !== undefined
      ) {
        saveBeatmapLibraryPrefs({
          source: s.beatmapSource,
          modeFilter: nextMode,
          statusFilter: nextStatus,
          sortBy: nextSort,
          myMapsOnly: nextMyMapsOnly,
        });
      }
      return patch;
    }),
  appendBeatmapPage: (incoming, totalSets, totalDiffs, revision, dbReady) =>
    set((s) => {
      if (incoming.length === 0) {
        return { beatmapTotalSets: totalSets, beatmapTotalDiffs: totalDiffs, beatmapRevision: revision, beatmapDbReady: dbReady };
      }
      const seen = new Set(s.beatmapSets.map((g) => g.setKey));
      const next = [...s.beatmapSets];
      for (const item of incoming) {
        if (!seen.has(item.setKey)) {
          seen.add(item.setKey);
          next.push(item);
        }
      }
      return {
        beatmapSets: next,
        beatmapTotalSets: totalSets,
        beatmapTotalDiffs: totalDiffs,
        beatmapRevision: revision,
        beatmapDbReady: dbReady,
      };
    }),
}));
