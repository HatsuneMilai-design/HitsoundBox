import { notifyLocalBeatmapSave } from '@/lib/desktopBridge';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { CommunityLibrary, SoundEntry, User } from '@/types';

export type DisplayMode = 'windowed' | 'maximized' | 'borderlessFullscreen';
export type BeatmapDownloadSourceMode = 'auto' | 'cloudRelayFirst' | 'osuDirectFirst';

export interface NativeBeatmapDownloadProgressEvent {
  downloadId: string;
  loaded: number;
  total: number | null;
  speedBytesPerSec: number;
  source: 'sayobot' | 'osu_direct' | string;
}

export interface NativeBeatmapDownloadResult {
  importUrl: string;
  filename: string;
  url: string;
  resolvedUrl: string;
  setId: number;
  beatmapId: number | null;
  source: 'sayobot' | 'osu_direct' | 'mino' | 'nekoha' | 'beatconnect' | string;
  fallbackNotice?: string;
}

export interface NativeUserSoundDownloadItem {
  visibility?: string;
  ownerId?: number;
  sha256?: string;
  url: string;
  relativePath: string;
  size: number;
}

export interface NativeUserSoundDownloadProgressEvent {
  downloadId: string;
  total: number;
  completed: number;
  downloaded: number;
  skipped: number;
  failed: number;
  currentPath: string;
  bytesDownloaded: number;
}

export interface NativeUserSoundFailedItem {
  relativePath: string;
  error: string;
}

export interface NativeUserSoundDownloadResult {
  folderPath: string;
  total: number;
  downloaded: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  failedItems: NativeUserSoundFailedItem[];
}

export interface CachedUserCatalog {
  userKey: string;
  username: string;
  folderName: string;
  updatedAt: number;
  matchedFiles: number;
  libraries: CommunityLibrary[];
  filesByLibrary: Record<string, SoundEntry[]>;
}

export interface LocalSoundCacheState {
  existingFolders: string[];
  cachedUsers: Record<string, CachedUserCatalog>;
  totalIndexedUrls: number;
}

export interface ReconcileLocalUserSoundsParams {
  userKey: string;
  username: string;
  libraries: CommunityLibrary[];
  filesByLibrary: Record<string, SoundEntry[]>;
  items: NativeUserSoundDownloadItem[];
}

export interface ReconcileLocalUserSoundsResult {
  userKey: string;
  folderName: string;
  matchedFiles: number;
  totalItems: number;
  catalog: CachedUserCatalog | null;
}

export interface ClientSettings {
  displayMode: DisplayMode;
  width: number;
  height: number;
  customCursor: boolean;
  sidebarAnimations: boolean;
  libraryCovers: boolean;
  siteVolume: number;
  localSongsFolder: string;
  localSkinsFolder: string;
  localSavedSongsFolder: string;
  timingAnalyzerExePath?: string;
  beatmapDownloadSourceMode: BeatmapDownloadSourceMode;
  updateNotifications: boolean;
  showFps: boolean;
  performanceMode: boolean;
}

export interface AuthStateSnapshot {
  signedIn: boolean;
  user: User | null;
  generation: number;
  online: boolean;
}

export interface BootstrapInfo {
  saveRecoveryFailed?: boolean;
  catalogDifficultyPaging?: boolean;
  port: number;
  origin: string;
  usedPreferredPort: boolean;
  dataRoot: string;
  apiBase: string;
  version: string;
  settings: ClientSettings;
  auth: AuthStateSnapshot;
}

export interface LoginStartResult {
  authorizationUrl: string;
  userCode: string;
  requestId: string;
}

export interface LoginPollEvent {
  attemptId?: string;
  status: 'pending' | 'success' | 'error' | 'expired' | string;
  message: string;
  finished: boolean;
  success: boolean;
}

export interface LocalBeatmapDifficulty {
  relativePath: string;
  path: string;
  audioPath: string;
  backgroundPath: string;
  folder: string;
  setKey: string;
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  creator: string;
  version: string;
  source: string;
  tags: string;
  beatmapId: number;
  setId: number;
  mode: number;
  ar: number;
  cs: number;
  od: number;
  hp: number;
  bpm: number;
  bpmMin: number;
  bpmMax: number;
  lengthSeconds: number;
  drainSeconds: number;
  addedMs: number | null;
  modifiedMs: number;
  hasModified: boolean;
  stars: number | null;
  statusCode: number;
  played: boolean | null;
}

export interface BeatmapSetGroup {
  setKey: string;
  representative: LocalBeatmapDifficulty;
  coverDiff: LocalBeatmapDifficulty;
  defaultDifficulty: LocalBeatmapDifficulty;
  difficultyCount: number;
  previewStars: (number | null)[];
  previewVersions: string[];
  maxStars: number;
  addedMs: number;
  modifiedMs: number;
}

export interface BeatmapScanProgressEvent {
  requestId: number | null;
  songsFolder: string;
  enumerated: number;
  previewReady: boolean;
}

export interface BeatmapScanResponse {
  totalSets: number;
  totalDiffs: number;
  skipped: number;
  cancelled: boolean;
  error: string;
  dbReady: boolean;
  changed: boolean;
  revision: number;
}

export interface BeatmapPageResponse {
  sets: BeatmapSetGroup[];
  totalSets: number;
  totalDiffs: number;
  cacheHit: boolean;
  dbReady: boolean;
  isPreview: boolean;
  revision: number;
  error: string;
  usedFts: boolean;
}

export interface BeatmapQueryResponse {
  paths: string[];
  error: string;
  usedFts: boolean;
}

export interface LocalImportPayload {
  kind: 'beatmap' | 'skin' | string;
  url: string;
  filename: string;
  preferredDifficulty?: string;
  localFolderPath?: string;
  localSourceFolder?: string;
  sourceGeneration?: number;
}

export interface LocalSaveResult {
  folderName: string;
  folderPath: string;
  rootPath: string;
  writtenFiles: number;
  writtenOsuNames?: string[];
}

export type LaunchAction =
  | { kind: 'showPage'; page: string }
  | { kind: 'openFile'; path: string };

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  displayMode: 'windowed',
  width: 1280,
  height: 800,
  customCursor: true,
  sidebarAnimations: true,
  libraryCovers: true,
  siteVolume: 50,
  localSongsFolder: '',
  localSkinsFolder: '',
  localSavedSongsFolder: '',
  timingAnalyzerExePath: '',
  beatmapDownloadSourceMode: 'auto',
  updateNotifications: true,
  showFps: false,
  performanceMode: false,
};

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window;
}

export async function getBootstrapInfo(): Promise<BootstrapInfo | null> {
  if (!isTauriRuntime()) return null;
  const info = await invoke<BootstrapInfo>('get_bootstrap_info');
  legacyCatalog = info.catalogDifficultyPaging !== true;
  return info;
}

export async function getSettings(): Promise<ClientSettings> {
  if (!isTauriRuntime()) return browserSettings;
  return invoke<ClientSettings>('get_settings');
}

let browserSettings = DEFAULT_CLIENT_SETTINGS;
let settingsWrites = Promise.resolve();

export function saveSettings(
  settings: Partial<ClientSettings>,
  onlyIfSongsUnset = false,
): Promise<ClientSettings> {
  const write = settingsWrites.then(async () => {
    if (!isTauriRuntime()) {
      if (!onlyIfSongsUnset || !browserSettings.localSongsFolder) {
        browserSettings = { ...browserSettings, ...settings };
      }
      return browserSettings;
    }
    try {
      return await invoke<ClientSettings>('save_settings', { settings, onlyIfSongsUnset });
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  });
  settingsWrites = write.then(() => {}, () => {});
  return write;
}

export async function authGetState(): Promise<AuthStateSnapshot | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AuthStateSnapshot>('auth_get_state');
}

export async function authRefreshUser(): Promise<AuthStateSnapshot | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AuthStateSnapshot>('auth_refresh_user');
}

export async function authStartLogin(attemptId: string): Promise<LoginStartResult> {
  return invoke<LoginStartResult>('auth_start_login', { attemptId });
}

export async function authCancelLogin(attemptId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('auth_cancel_login', { attemptId });
}

export async function authLogout(): Promise<AuthStateSnapshot | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AuthStateSnapshot>('auth_logout');
}

export async function detectOsuSongsFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>('detect_osu_songs_folder_cmd');
}

export async function detectOsuSkinsFolder(): Promise<string> {
  if (!isTauriRuntime()) return '';
  return invoke<string>('detect_osu_skins_folder_cmd');
}

export async function scanLocalBeatmaps(songsFolder: string, requestId?: number): Promise<BeatmapScanResponse> {
  return invoke<BeatmapScanResponse>('scan_local_beatmaps_cmd', { songsFolder, requestId });
}

export async function cancelBeatmapScan(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_beatmap_scan');
}

export async function queryLocalBeatmaps(
  songsFolder: string,
  expression: string,
  modeFilter: number,
  statusFilter: number,
): Promise<BeatmapQueryResponse> {
  return invoke<BeatmapQueryResponse>('query_local_beatmaps_cmd', {
    songsFolder,
    expression,
    modeFilter,
    statusFilter,
  });
}

export interface LocalCatalogQuery {
  songsFolder: string;
  expression: string;
  modeFilter: number;
  statusFilter: number;
  sortBy: string;
}

export interface DifficultyPageResponse {
  revision: number;
  offset: number;
  totalDiffs: number;
  difficulties: LocalBeatmapDifficulty[];
  error: string;
}

type LegacySet = Omit<BeatmapSetGroup, 'difficultyCount' | 'defaultDifficulty' | 'previewStars' | 'previewVersions'> & {
  difficulties: LocalBeatmapDifficulty[];
};
const legacyRows = new WeakMap<BeatmapSetGroup, LocalBeatmapDifficulty[]>();
const summaryCommand = 'query_local_beatmap_summary_page_cmd';
let legacyCatalog = false;

/** A frontend OTA can precede the native capability. Preserve legacy ABI without masking access or query errors. */
export async function queryLocalBeatmapPage(params: LocalCatalogQuery & { offset: number; limit: number }): Promise<BeatmapPageResponse> {
  if (!legacyCatalog) {
    try { return await invoke<BeatmapPageResponse>(summaryCommand, { ...params }); }
    catch (error) {
      const message = String(error);
      if (!message.includes(summaryCommand) || !/(?:command[^\n]*not found|unknown command|unrecognized command)/i.test(message)) throw error;
      legacyCatalog = true;
    }
  }
  const page = await invoke<Omit<BeatmapPageResponse, 'sets'> & { sets: LegacySet[] }>('query_local_beatmap_page_cmd', { ...params });
  return { ...page, sets: page.sets.map(({ difficulties, ...set }) => {
    const preview = difficulties.slice(0, 14);
    const summary = { ...set, defaultDifficulty: difficulties.at(-1) ?? set.representative,
      difficultyCount: difficulties.length, previewStars: preview.map(d => d.stars), previewVersions: preview.map(d => d.version) };
    legacyRows.set(summary, difficulties);
    return summary;
  }) };
}

export async function queryLocalBeatmapDifficultyPage(group: BeatmapSetGroup, params: LocalCatalogQuery & {
  revision: number; offset: number; limit: number; path?: string; recommended?: boolean;
}): Promise<DifficultyPageResponse> {
  const legacy = legacyRows.get(group);
  if (legacy) {
    const found = params.recommended ? legacy.reduce((best, d, i) => {
      const old = legacy[best];
      return (d.mode === 0) !== (old.mode === 0) ? (d.mode === 0 ? i : best) : (d.stars ?? -1) > (old.stars ?? -1) ? i : best;
    }, 0) : params.path ? legacy.findIndex(d => d.path === params.path) : -1;
    const offset = found >= 0 ? Math.floor(found / params.limit) * params.limit : params.offset;
    return { revision: params.revision, offset, totalDiffs: legacy.length, difficulties: legacy.slice(offset, offset + params.limit), error: '' };
  }
  const { songsFolder, expression, modeFilter, statusFilter, sortBy, revision, offset, limit, path, recommended } = params;
  return invoke<DifficultyPageResponse>('query_local_beatmap_difficulty_page_cmd', {
    songsFolder, expression, modeFilter, statusFilter, sortBy, revision, offset, limit, path, recommended, setKey: group.setKey,
  });
}

export async function openLocalBeatmapInEditor(osuPath: string): Promise<LocalImportPayload> {
  return invoke<LocalImportPayload>('open_local_beatmap_in_editor', { osuPath });
}

export async function importLocalFilePath(path: string): Promise<LocalImportPayload> {
  return invoke<LocalImportPayload>('import_local_file_path', { path });
}

export async function getSavedSongsFolder(): Promise<string> {
  if (!isTauriRuntime()) return '';
  return invoke<string>('get_saved_songs_folder_cmd');
}

export async function saveLocalBeatmapFolder(
  zipBytes: Uint8Array,
  suggestedFolderName: string,
  boundFolderPath: string | null,
  targetSourceFolder?: string | null,
  sourceOsuNames: readonly string[] = [],
  opts: { forceNewFolder?: boolean; sourceGeneration?: number } = {},
): Promise<LocalSaveResult> {
  const forceNewFolder = Boolean(opts.forceNewFolder);
  if (!forceNewFolder && targetSourceFolder &&
      (!Number.isSafeInteger(opts.sourceGeneration) || (opts.sourceGeneration ?? 0) <= 0)) {
    throw new Error('源目录授权已失效，请重新打开谱面或另存到客户端');
  }
  const saved = await invoke<LocalSaveResult>('save_local_beatmap_folder_cmd', zipBytes, {
    headers: {
      'x-hsb-suggested-folder': encodeURIComponent(suggestedFolderName),
      'x-hsb-force-new-folder': String(forceNewFolder),
      ...(!forceNewFolder && boundFolderPath ? { 'x-hsb-bound-folder-path': encodeURIComponent(boundFolderPath) } : {}),
      ...(!forceNewFolder && targetSourceFolder ? {
        'x-hsb-target-source-folder': encodeURIComponent(targetSourceFolder),
        'x-hsb-source-generation': String(opts.sourceGeneration),
        'x-hsb-source-osu-names': encodeURIComponent(JSON.stringify(sourceOsuNames)),
      } : {}),
    },
  });
  notifyLocalBeatmapSave(saved.rootPath);
  return saved;
}

export async function openLocalFolder(path?: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('open_local_folder_cmd', { path: path || null });
}

// One consumer per WebView. Rust notifications only signal that the ordered queue has work.
export function createLaunchQueue(take: () => Promise<LaunchAction[]>) {
  let consumer: ((action: LaunchAction) => Promise<void>) | null = null;
  const pending: LaunchAction[] = [];
  let running = false;
  let requested = false;

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (consumer && (pending.length || requested)) {
        if (pending.length) {
          const action = pending.shift()!;
          try {
            await consumer(action);
          } catch (err) {
            console.error('启动操作失败', err);
          }
        } else {
          requested = false;
          pending.push(...await take());
        }
      }
    } finally {
      running = false;
    }
  }

  function wake() {
    requested = true;
    void drain().catch((err) => console.error('读取启动操作失败', err));
  }

  return {
    wake,
    attach(handler: (action: LaunchAction) => Promise<void>) {
      consumer = handler;
      wake();
      return () => { if (consumer === handler) consumer = null; };
    },
  };
}

export const launchQueue = createLaunchQueue(takePendingLaunchActions);

export async function takePendingLaunchActions(): Promise<LaunchAction[]> {
  if (!isTauriRuntime()) return [];
  return invoke<LaunchAction[]>('take_pending_launch_actions');
}

export async function downloadBeatmapArchiveNativeCmd(params: {
  downloadId: string;
  url: string;
  sourceMode?: BeatmapDownloadSourceMode;
}): Promise<NativeBeatmapDownloadResult> {
  return invoke<NativeBeatmapDownloadResult>('download_beatmap_archive_cmd', {
    downloadId: params.downloadId,
    url: params.url,
    sourceMode: params.sourceMode ?? null,
  });
}

export async function cancelBeatmapDownloadNativeCmd(downloadId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_beatmap_download_cmd', { downloadId });
}

export async function downloadUserSoundsNativeCmd(params: {
  downloadId: string;
  username: string;
  items: NativeUserSoundDownloadItem[];
}): Promise<NativeUserSoundDownloadResult> {
  return invoke<NativeUserSoundDownloadResult>('download_user_sounds_cmd', params);
}

export async function cancelUserSoundsDownloadNativeCmd(downloadId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_user_sounds_download_cmd', { downloadId });
}

export async function getLocalSoundCacheStateCmd(): Promise<LocalSoundCacheState | null> {
  if (!isTauriRuntime()) return null;
  return invoke<LocalSoundCacheState>('get_local_sound_cache_state_cmd');
}

export async function reconcileLocalUserSoundsCmd(
  params: ReconcileLocalUserSoundsParams,
): Promise<ReconcileLocalUserSoundsResult | null> {
  if (!isTauriRuntime()) return null;
  return invoke<ReconcileLocalUserSoundsResult>('reconcile_local_user_sounds_cmd', { req: params });
}

export async function pickDirectoryDialog(title: string, defaultPath?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const chosen = await invoke<string | null>('pick_local_folder_cmd', {
    title,
    defaultPath: defaultPath || null,
  });
  return typeof chosen === 'string' && chosen.trim() ? chosen.replaceAll('\\', '/') : null;
}

export interface ExternalTimingAnlyzResult {
  bpm: number;
  offsetMs: number;
  exePath: string;
  warnings: string[];
  rawDiagnostics: string;
}

export async function detectTimingAnalyzerExe(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const found = await invoke<string | null>('detect_timing_analyzer_exe_cmd');
  return typeof found === 'string' && found.trim() ? found : null;
}

export async function pickTimingAnalyzerExe(defaultPath?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const chosen = await invoke<string | null>('pick_timing_analyzer_exe_cmd', {
    title: '选择 TimingAnlyz.exe',
    defaultPath: defaultPath?.trim() ? defaultPath.trim() : null,
  });
  return typeof chosen === 'string' && chosen.trim() ? chosen : null;
}

export async function runExternalTimingAnalyzer(params: {
  exePath: string;
  audioPath?: string | null;
  wavBytesBase64?: string | null;
  knownBpm?: number;
}): Promise<ExternalTimingAnlyzResult> {
  if (!isTauriRuntime()) {
    throw new Error('仅桌面客户端支持调用外部 TimingAnlyz.exe');
  }
  return invoke<ExternalTimingAnlyzResult>('run_external_timing_analyzer_cmd', {
    exePath: params.exePath,
    audioPath: params.audioPath?.trim() ? params.audioPath.trim() : null,
    wavBytesBase64: params.wavBytesBase64 ?? null,
    knownBpm: params.knownBpm ?? null,
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
  const safe = parsed.toString();
  if (isTauriRuntime()) {
    await openUrl(safe);
  } else {
    window.open(safe, '_blank', 'noopener,noreferrer');
  }
}

export async function listenTauriEvent<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<T>(event, (ev) => handler(ev.payload));
}

async function setWindowShadowBestEffort(
  win: ReturnType<typeof getCurrentWindow>,
  enable: boolean,
): Promise<void> {
  if (typeof win.setShadow !== 'function') return;
  try {
    await win.setShadow(enable);
  } catch {
    // Older desktop shells without core:window:allow-set-shadow ignore shadow toggling cleanly.
  }
}

export async function applyWindowDisplayMode(settings: ClientSettings): Promise<void> {
  if (!isTauriRuntime()) return;
  const win = getCurrentWindow();
  if (settings.displayMode === 'borderlessFullscreen') {
    await setWindowShadowBestEffort(win, false);
    await win.setFullscreen(true);
    return;
  }
  if (await win.isFullscreen()) {
    await win.setFullscreen(false);
    await setWindowShadowBestEffort(win, true);
  }
  if (settings.displayMode === 'maximized') {
    if (!(await win.isMaximized())) {
      await win.maximize();
    }
  } else {
    if (await win.isMaximized()) {
      await win.unmaximize();
    }
    if (settings.width >= 640 && settings.height >= 360) {
      await win.setSize(new LogicalSize(settings.width, settings.height));
    }
  }
}

export async function toggleWindowFullscreen(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const win = getCurrentWindow();
  const next = !(await win.isFullscreen());
  if (next) {
    await setWindowShadowBestEffort(win, false);
    await win.setFullscreen(true);
  } else {
    await win.setFullscreen(false);
    await setWindowShadowBestEffort(win, true);
  }
  return next;
}

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const win = getCurrentWindow();
  await win.toggleMaximize();
  return win.isMaximized();
}

export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().close();
}

export async function destroyWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().destroy();
}

export async function startWindowDrag(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().startDragging();
}

export function localBeatmapMediaUrl(filePath: string, width?: number): string {
  const base = `/__desktop/local-beatmap-media?path=${encodeURIComponent(filePath)}`;
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
    return `${base}&w=${Math.round(width)}`;
  }
  return base;
}

export interface FrontendOtaStatus {
  shellVersion: string;
  activeBundleVersion: string | null;
  pendingBundleVersion: string | null;
  pendingNotes: string | null;
  pendingPubDate: string | null;
  lastGoodBundleVersion: string | null;
  usingOta: boolean;
  bootConfirmed: boolean;
  bootToken?: string;
}

export interface ConfirmFrontendBootParams {
  bootToken?: string;
  bundleVersion?: string;
}

export interface FrontendOtaCheckResult {
  status: 'upToDate' | 'readyToApply' | 'skippedFailed' | 'shellTooOld' | 'disabledInDev';
  bundleVersion: string | null;
  notes: string | null;
  pubDate: string | null;
  requiredShellVersion: string | null;
  otaStatus: FrontendOtaStatus;
}

export const getFrontendOtaStatus = () => invoke<FrontendOtaStatus>('get_frontend_ota_status');
export const checkFrontendOta = () => invoke<FrontendOtaCheckResult>('check_frontend_ota');
export const applyPendingFrontendOta = () => invoke<FrontendOtaStatus>('apply_pending_frontend_ota');
export const confirmFrontendBootOk = (params?: ConfirmFrontendBootParams) =>
  params && (params.bootToken !== undefined || params.bundleVersion !== undefined)
    ? invoke<FrontendOtaStatus>('confirm_frontend_boot_ok', {
        ...(params.bootToken !== undefined ? { bootToken: params.bootToken } : {}),
        ...(params.bundleVersion !== undefined ? { bundleVersion: params.bundleVersion } : {}),
      })
    : invoke<FrontendOtaStatus>('confirm_frontend_boot_ok');

export interface NativeMidiTimbreStatus {
  id: string;
  builtIn: boolean;
  installed: boolean;
  fileCount: number;
  totalBytes: number;
  dirPath: string;
}

export interface NativeMidiTimbreDownloadFile {
  file: string;
  rootNote: number;
  layer: string;
  bytes: number;
  sha256: string;
}

export interface NativeMidiTimbreProgressEvent {
  id: string;
  completed: number;
  total: number;
  currentFile: string;
}

export const getMidiTimbreStatus = () =>
  invoke<NativeMidiTimbreStatus[]>('midi_timbre_status_cmd');

export const downloadMidiTimbre = (
  id: string,
  packId: string,
  files: NativeMidiTimbreDownloadFile[],
) =>
  invoke<NativeMidiTimbreStatus>('midi_timbre_download_cmd', {
    id,
    packId,
    files,
  });

export const deleteMidiTimbre = (id: string) =>
  invoke<NativeMidiTimbreStatus>('midi_timbre_delete_cmd', { id });

export function listenMidiTimbreProgress(
  handler: (event: NativeMidiTimbreProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return Promise.resolve(() => {});
  return listen<NativeMidiTimbreProgressEvent>('hsb://midi-timbre-progress', (ev) => {
    handler(ev.payload);
  });
}
