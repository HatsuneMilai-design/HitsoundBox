use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;

use crate::auth::{AuthManager, AuthStateSnapshot, LoginStartResult};
use crate::beatmap_download::{
    download_beatmap_archive, BeatmapDownloadManager, BeatmapDownloadProgressEvent,
    BeatmapDownloadResult,
};
use crate::beatmap_index::catalog::{BeatmapCatalog, IndexedBeatmapSet, SortKey};
use crate::beatmap_index::db::{load_display_rows, open_readonly_validated, same_songs_root};
use crate::beatmap_index::parser::DifficultyRow;
use crate::beatmap_index::scanner::scan_local_beatmaps_smart;
use crate::files::{pack_local_osu_with_audio, read_bounded_local_file, OsuDigests};
use crate::local_save::{
    resolve_saved_songs_root, save_beatmap_to_local_folder, save_beatmap_zip_to_source,
    LocalSaveResult,
};
use crate::local_sound_cache::{
    LocalSoundCache, LocalSoundCacheStateResponse, ReconcileLocalUserSoundsRequest,
    ReconcileLocalUserSoundsResult,
};
use crate::osu_db::{
    read_stable_beatmap_cache, stable_cache_fingerprint, suggested_local_songs_folder,
};
use crate::server::LocalServerState;
use crate::settings::{
    save_settings_atomic, BeatmapDownloadSourceMode, ClientSettings, ClientSettingsPatch,
};
use crate::skins::suggested_local_skins_folder;
use crate::timing_anlyz::{
    canonical_local, detect_timing_analyzer_exe, local_path_syntax, run_timing_anlyz,
    validated_exe, ExternalTimingAnlyzResult,
};
use crate::user_sound_download::{
    download_user_sounds, sanitize_path_segment, DownloadSession, DownloadTransport,
    UserSoundDownloadItem, UserSoundDownloadManager, UserSoundDownloadResult,
};

const PROGRESS_THROTTLE: Duration = Duration::from_millis(120);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LaunchAction {
    ShowPage { page: String },
    OpenFile { path: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BeatmapRootKind {
    Songs = 0,
    Saved = 1,
}

pub struct ApprovedBeatmapSource {
    folder: String,
    osu_digests: OsuDigests,
}

impl ApprovedBeatmapSource {
    fn requested_digests(&self, requested: &HashSet<String>) -> Result<OsuDigests, String> {
        let mut digests = OsuDigests::new();
        for name in requested {
            let key = name.to_lowercase();
            let digest = self
                .osu_digests
                .get(&key)
                .ok_or_else(|| format!("谱面「{name}」未导入或源目录授权已变化，请重新打开谱面"))?;
            digests.insert(key, *digest);
        }
        Ok(digests)
    }
}

pub struct BoundedApprovalSet {
    max_len: usize,
    order: VecDeque<String>,
    set: HashSet<String>,
    queued_pending: HashMap<String, usize>,
    drained_pending: HashMap<String, usize>,
}

impl BoundedApprovalSet {
    pub fn new(max_len: usize) -> Self {
        Self {
            max_len: max_len.max(1),
            order: VecDeque::new(),
            set: HashSet::new(),
            queued_pending: HashMap::new(),
            drained_pending: HashMap::new(),
        }
    }

    pub fn insert(&mut self, key: String) {
        if self.set.contains(&key) {
            return;
        }
        while self.set.len() >= self.max_len {
            if let Some(oldest) = self.order.pop_front() {
                self.set.remove(&oldest);
            } else {
                break;
            }
        }
        self.order.push_back(key.clone());
        self.set.insert(key);
    }

    /// Retain one-shot authorization for queued launch files without being evicted by `max_len`
    /// until drained and consumed.
    pub fn insert_pending(&mut self, key: String) {
        *self.queued_pending.entry(key).or_insert(0) += 1;
    }

    /// Move only the specific drained launch authorizations into the active WebView's drained batch
    /// when `take_pending_launch_actions` runs, leaving concurrently enqueued approvals untouched.
    pub fn mark_pending_drained_keys<I>(&mut self, keys: I)
    where
        I: IntoIterator<Item = String>,
    {
        for key in keys {
            if let Some(count) = self.queued_pending.get_mut(&key) {
                if *count <= 1 {
                    self.queued_pending.remove(&key);
                } else {
                    *count -= 1;
                }
                *self.drained_pending.entry(key).or_insert(0) += 1;
            }
        }
    }

    /// Reclaim unconsumed authorizations from a previous WebView document load when a new
    /// document (`index.html`) is served, preventing unbounded retention across reloads.
    pub fn purge_drained_pending(&mut self) {
        self.drained_pending.clear();
    }

    /// Consume a pending launch authorization (moving it into the bounded retained set) or verify
    /// an already retained authorization.
    pub fn consume(&mut self, key: &str) -> bool {
        let mut consumed = false;
        for map in [&mut self.drained_pending, &mut self.queued_pending] {
            if let Some(count) = map.get_mut(key) {
                if *count <= 1 {
                    map.remove(key);
                } else {
                    *count -= 1;
                }
                consumed = true;
                break;
            }
        }
        if consumed {
            self.insert(key.to_string());
            return true;
        }
        self.set.contains(key)
    }

    pub fn contains(&self, key: &str) -> bool {
        self.drained_pending.contains_key(key)
            || self.queued_pending.contains_key(key)
            || self.set.contains(key)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.set.len()
    }

    #[cfg(test)]
    pub fn pending_len(&self) -> usize {
        self.queued_pending.len() + self.drained_pending.len()
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.set.is_empty() && self.queued_pending.is_empty() && self.drained_pending.is_empty()
    }
}

pub struct AppState {
    pub save_recovery_failed: bool,
    pub startup_splash: Arc<crate::startup_splash::StartupSplashController>,
    pub frontend_ota: Arc<crate::frontend_ota::FrontendOtaManager>,
    pub data_root: PathBuf,
    pub default_saved_songs_root: PathBuf,
    pub hitsound_root: PathBuf,
    pub resources_root: PathBuf,
    pub auth: Arc<AuthManager>,
    pub beatmap_downloads: Arc<BeatmapDownloadManager>,
    pub user_sound_downloads: Arc<UserSoundDownloadManager>,
    pub midi_timbres: Arc<crate::midi_timbres::MidiTimbreManager>,
    pub local_sound_cache: Arc<LocalSoundCache>,
    pub server: Arc<LocalServerState>,
    pub settings: RwLock<ClientSettings>,
    pub index_io: Mutex<()>,
    pub scan_cancel: Mutex<Option<Arc<AtomicBool>>>,
    pub beatmap_catalogs: RwLock<[Option<Arc<BeatmapCatalog>>; 2]>,
    pub beatmap_revision: AtomicU64,
    pub pending_launch: Arc<Mutex<Vec<LaunchAction>>>,
    pub approved_launch_files: Arc<Mutex<BoundedApprovalSet>>,
    pub approved_settings_roots: Mutex<HashSet<String>>,
    pub approved_beatmap_sources: Mutex<BTreeMap<u64, ApprovedBeatmapSource>>,
    pub approved_beatmap_source_gen: AtomicU64,
    pub approved_analyzers: Mutex<HashSet<PathBuf>>,
    pub loaded_beatmap_audio: Mutex<HashSet<PathBuf>>,
}

impl AppState {
    pub fn approve_settings_root(&self, path: &Path) {
        if let Some(key) = normalize_approval_key(path) {
            if let Ok(mut guard) = self.approved_settings_roots.lock() {
                if guard.len() >= 128 {
                    guard.clear();
                }
                guard.insert(key);
            }
        }
    }

    pub fn is_settings_root_approved(&self, path: &Path) -> bool {
        let Some(key) = normalize_approval_key(path) else {
            return false;
        };
        self.approved_settings_roots
            .lock()
            .is_ok_and(|guard| guard.contains(&key))
    }

    pub fn is_launch_file_approved(&self, path: &Path) -> bool {
        let Some(key) = normalize_approval_key(path) else {
            return false;
        };
        self.approved_launch_files
            .lock()
            .is_ok_and(|guard| guard.contains(&key))
    }

    pub fn consume_launch_file_approval(&self, path: &Path) -> bool {
        let Some(key) = normalize_approval_key(path) else {
            return false;
        };
        self.approved_launch_files
            .lock()
            .is_ok_and(|mut guard| guard.consume(&key))
    }
    pub fn beatmap_db_path_for(&self, is_saved: bool) -> PathBuf {
        if is_saved {
            self.data_root.join("saved_beatmap_index.db")
        } else {
            self.data_root.join("beatmap_index.db")
        }
    }

    pub fn close_beatmap_reader_for(&self, idx: usize) {
        if let Ok(guard) = self.beatmap_catalogs.read() {
            if let Some(catalog) = &guard[idx] {
                catalog.invalidate_reader();
            }
        }
    }

    pub fn next_beatmap_revision(&self) -> u64 {
        self.beatmap_revision.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn resolve_configured_beatmap_root(&self, root: &str) -> Result<BeatmapRootKind, String> {
        let settings = self.settings.read().map_err(|_| "设置锁异常")?;
        let root_clean = root.trim().replace('\\', "/");
        if root_clean.is_empty() {
            return Err("Songs 目录已更改".to_string());
        }
        if !settings.local_songs_folder.is_empty()
            && same_songs_root(&settings.local_songs_folder, &root_clean)
        {
            if !is_safe_songs_root(Path::new(&root_clean), &self.data_root) {
                return Err("请选择有效的 osu! Songs 文件夹".to_string());
            }
            return Ok(BeatmapRootKind::Songs);
        }
        if let Ok(saved_root) = checked_saved_songs_root(
            &self.data_root,
            &self.default_saved_songs_root,
            &settings.local_saved_songs_folder,
        ) {
            let saved_str = saved_root.to_string_lossy().replace('\\', "/");
            if same_songs_root(&saved_str, &root_clean) {
                return Ok(BeatmapRootKind::Saved);
            }
        }
        Err("Songs 目录已更改".to_string())
    }

    /// Return the in-memory `BeatmapCatalog` for `root_clean`, or hydrate it directly
    /// from an existing validated `beatmap_index.db` / `saved_beatmap_index.db` without touching `Songs/` or `osu!.db`.
    pub fn warm_load_beatmap_catalog(&self, root_clean: &str) -> Option<Arc<BeatmapCatalog>> {
        let kind = self.resolve_configured_beatmap_root(root_clean).ok()?;
        let idx = kind as usize;
        if let Ok(guard) = self.beatmap_catalogs.read() {
            if let Some(cat) = guard[idx].as_ref() {
                if same_songs_root(&cat.root, root_clean) {
                    return Some(cat.clone());
                }
            }
        }

        if !Path::new(root_clean).is_dir() {
            return None;
        }

        let db_path = self.beatmap_db_path_for(kind == BeatmapRootKind::Saved);
        let _io = self.index_io.try_lock().ok()?;
        let (conn, rows) = load_display_rows(&db_path, root_clean).ok()?;
        let rev = self.next_beatmap_revision();
        let catalog = Arc::new(BeatmapCatalog::from_rows(
            root_clean.to_string(),
            rev,
            false,
            rows,
        ));

        catalog.attach_reader(conn);

        if let Ok(mut guard) = self.beatmap_catalogs.write() {
            if let Some(existing) = guard[idx].as_ref() {
                if same_songs_root(&existing.root, root_clean) && !existing.is_preview {
                    return Some(existing.clone());
                }
            }
            guard[idx] = Some(catalog.clone());
        }

        Some(catalog)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapInfo {
    pub save_recovery_failed: bool,
    pub catalog_difficulty_paging: bool,
    pub port: u16,
    pub origin: String,
    pub used_preferred_port: bool,
    pub data_root: String,
    pub api_base: String,
    pub version: String,
    pub settings: ClientSettings,
    pub auth: AuthStateSnapshot,
}

#[derive(Serialize)]
#[serde(remote = "DifficultyRow", rename_all = "camelCase")]
pub struct BeatmapDifficultyDto {
    pub relative_path: String,
    pub path: String,
    pub audio_path: String,
    pub background_path: String,
    pub folder: String,
    pub set_key: String,
    pub title: String,
    pub title_unicode: String,
    pub artist: String,
    pub artist_unicode: String,
    pub creator: String,
    pub version: String,
    pub source: String,
    pub tags: String,
    pub beatmap_id: i64,
    pub set_id: i64,
    pub mode: i32,
    pub ar: f64,
    pub cs: f64,
    pub od: f64,
    pub hp: f64,
    pub bpm: f64,
    pub bpm_min: f64,
    pub bpm_max: f64,
    pub length_seconds: f64,
    pub drain_seconds: f64,
    pub added_ms: Option<i64>,
    pub modified_ms: i64,
    pub has_modified: bool,
    pub stars: Option<f64>,
    pub status_code: u8,
    pub played: Option<bool>,
}

#[derive(Serialize)]
struct DifficultyRef<'a>(#[serde(with = "BeatmapDifficultyDto")] &'a DifficultyRow);

fn serialize_difficulties<S: serde::Serializer>(
    rows: &[Arc<DifficultyRow>],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_seq(rows.iter().map(|row| DifficultyRef(row.as_ref())))
}

#[derive(Clone, Debug)]
pub struct BeatmapSetGroupDto(Arc<IndexedBeatmapSet>);

impl From<Arc<IndexedBeatmapSet>> for BeatmapSetGroupDto {
    fn from(set: Arc<IndexedBeatmapSet>) -> Self {
        Self(set)
    }
}

impl Serialize for BeatmapSetGroupDto {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Group<'a> {
            set_key: &'a str,
            representative: DifficultyRef<'a>,
            cover_diff: DifficultyRef<'a>,
            #[serde(serialize_with = "serialize_difficulties")]
            difficulties: &'a [Arc<DifficultyRow>],
            max_stars: f64,
            added_ms: i64,
            modified_ms: i64,
        }
        let set = &self.0;
        Group {
            set_key: &set.set_key,
            representative: DifficultyRef(set.representative()),
            cover_diff: DifficultyRef(set.cover_diff()),
            difficulties: &set.difficulties,
            max_stars: set.max_stars,
            added_ms: set.added_ms,
            modified_ms: set.modified_ms,
        }
        .serialize(serializer)
    }
}

#[derive(Clone, Debug)]
pub struct BeatmapSetSummaryDto(Arc<IndexedBeatmapSet>);

impl From<Arc<IndexedBeatmapSet>> for BeatmapSetSummaryDto {
    fn from(set: Arc<IndexedBeatmapSet>) -> Self {
        Self(set)
    }
}

impl Serialize for BeatmapSetSummaryDto {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Summary<'a> {
            set_key: &'a str,
            representative: DifficultyRef<'a>,
            cover_diff: DifficultyRef<'a>,
            default_difficulty: DifficultyRef<'a>,
            difficulty_count: usize,
            preview_stars: Vec<Option<f64>>,
            preview_versions: Vec<&'a str>,
            max_stars: f64,
            added_ms: i64,
            modified_ms: i64,
        }
        let set = &self.0;
        Summary {
            set_key: &set.set_key,
            representative: DifficultyRef(set.representative()),
            cover_diff: DifficultyRef(set.cover_diff()),
            default_difficulty: DifficultyRef(
                set.difficulties.last().expect("non-empty indexed set"),
            ),
            difficulty_count: set.difficulties.len(),
            preview_stars: set.difficulties.iter().take(14).map(|d| d.stars).collect(),
            preview_versions: set
                .difficulties
                .iter()
                .take(14)
                .map(|d| d.version.as_str())
                .collect(),
            max_stars: set.max_stars,
            added_ms: set.added_ms,
            modified_ms: set.modified_ms,
        }
        .serialize(serializer)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatmapDifficultyPageResponse {
    pub revision: u64,
    pub offset: usize,
    pub total_diffs: usize,
    #[serde(serialize_with = "serialize_difficulties")]
    pub difficulties: Vec<Arc<DifficultyRow>>,
    pub error: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatmapScanProgressEvent {
    pub request_id: Option<u64>,
    pub songs_folder: String,
    pub enumerated: usize,
    pub preview_ready: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatmapScanResponse {
    pub total_sets: usize,
    pub total_diffs: usize,
    pub skipped: usize,
    pub cancelled: bool,
    pub error: String,
    pub db_ready: bool,
    pub changed: bool,
    pub revision: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatmapPageResponse<G = BeatmapSetGroupDto> {
    pub sets: Vec<G>,
    pub total_sets: usize,
    pub total_diffs: usize,
    pub cache_hit: bool,
    pub db_ready: bool,
    pub is_preview: bool,
    pub revision: u64,
    pub error: String,
    pub used_fts: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatmapQueryResponse {
    pub paths: Vec<String>,
    pub error: String,
    pub used_fts: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalImportPayload {
    pub kind: String,
    pub url: String,
    pub filename: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_difficulty: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_folder_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_folder_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_source_folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_generation: Option<u64>,
}

pub(crate) fn is_unc_or_device_path(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    if raw.starts_with(r"\\") || raw.starts_with("//") {
        return true;
    }
    path.components().any(|c| {
        matches!(
            c,
            std::path::Component::Prefix(p)
                if matches!(
                    p.kind(),
                    std::path::Prefix::UNC(_, _)
                        | std::path::Prefix::VerbatimUNC(_, _)
                        | std::path::Prefix::DeviceNS(_)
                )
        )
    })
}

pub(crate) fn normalize_approval_key(path: &Path) -> Option<String> {
    if is_unc_or_device_path(path) || !path.is_absolute() {
        return None;
    }
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    canonicalize_logical_path(path)
}

pub(crate) fn is_sensitive_os_dir(cand_norm: &str) -> bool {
    #[cfg(windows)]
    {
        let mut blocked_roots: Vec<String> = Vec::new();
        for var in [
            "APPDATA",
            "WINDIR",
            "SYSTEMROOT",
            "PROGRAMFILES",
            "PROGRAMFILES(X86)",
            "PROGRAMW6432",
            "PROGRAMDATA",
        ] {
            if let Ok(val) = std::env::var(var) {
                let p = PathBuf::from(val.trim());
                if !p.as_os_str().is_empty() && !is_unc_or_device_path(&p) {
                    if let Some(norm) = canonicalize_logical_path(&p) {
                        blocked_roots.push(norm);
                    }
                }
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let ssh = PathBuf::from(profile.trim()).join(".ssh");
            if !is_unc_or_device_path(&ssh) {
                if let Some(norm) = canonicalize_logical_path(&ssh) {
                    blocked_roots.push(norm);
                }
            }
        }
        for blocked in blocked_roots {
            if is_path_inside_norm(&blocked, cand_norm) {
                return true;
            }
        }
    }
    #[cfg(not(windows))]
    let _ = cand_norm;
    false
}

fn is_path_inside_norm(parent_norm: &str, child_norm: &str) -> bool {
    let p = parent_norm.trim_end_matches('/');
    let c = child_norm.trim_end_matches('/');
    c == p || c.starts_with(&format!("{p}/"))
}

pub(crate) fn is_canonical_local_path(canon: &Path) -> bool {
    #[cfg(windows)]
    {
        matches!(
            canon.components().next(),
            Some(std::path::Component::Prefix(p))
                if matches!(
                    p.kind(),
                    std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)
                )
        )
    }
    #[cfg(not(windows))]
    {
        canon.is_absolute() && !is_unc_or_device_path(canon)
    }
}

fn canonicalize_logical_path(candidate: &Path) -> Option<String> {
    if is_unc_or_device_path(candidate) {
        return None;
    }
    let mut existing = candidate.to_path_buf();
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        let name = existing.file_name()?.to_os_string();
        missing.push(name);
        existing = existing.parent()?.to_path_buf();
    }
    let mut canon = fs::canonicalize(&existing).ok()?;
    if !is_canonical_local_path(&canon) {
        return None;
    }
    for seg in missing.into_iter().rev() {
        let s = seg.to_string_lossy();
        if s.is_empty() || s == "." || s == ".." {
            return None;
        }
        canon.push(seg);
    }
    let mut norm = canon.to_string_lossy().replace('\\', "/").to_lowercase();
    if let Some(stripped) = norm.strip_prefix("//?/") {
        norm = stripped.to_string();
    }
    Some(norm)
}

fn is_path_inside(parent: &Path, child: &Path) -> bool {
    if is_unc_or_device_path(parent) || is_unc_or_device_path(child) {
        return false;
    }
    let Ok(p) = fs::canonicalize(parent) else {
        return false;
    };
    let Ok(c) = fs::canonicalize(child) else {
        return false;
    };
    if !is_canonical_local_path(&p) || !is_canonical_local_path(&c) {
        return false;
    }
    let ps = p.to_string_lossy().replace('\\', "/").to_lowercase();
    let cs = c.to_string_lossy().replace('\\', "/").to_lowercase();
    is_path_inside_norm(&ps, &cs)
}

pub(crate) fn is_safe_songs_root(candidate: &Path, data_root: &Path) -> bool {
    if is_unc_or_device_path(candidate) || !candidate.is_absolute() || !candidate.is_dir() {
        return false;
    }
    let Ok(canon) = fs::canonicalize(candidate) else {
        return false;
    };
    if !is_canonical_local_path(&canon) {
        return false;
    }
    // Reject filesystem roots (e.g. C:\ or /).
    if canon.parent().is_none() {
        return false;
    }
    let mut norm = canon.to_string_lossy().replace('\\', "/").to_lowercase();
    if let Some(stripped) = norm.strip_prefix("//?/") {
        norm = stripped.to_string();
    }
    if is_sensitive_os_dir(&norm) {
        return false;
    }
    // Never allow serving or indexing the app's own data_root (contains session.dpapi / webview2).
    if is_path_inside(data_root, candidate) || is_path_inside(candidate, data_root) {
        return false;
    }
    true
}

pub(crate) fn is_safe_skins_root(candidate: &Path, data_root: &Path) -> bool {
    is_safe_songs_root(candidate, data_root)
}

fn is_safe_saved_songs_root(candidate: &Path, data_root: &Path) -> bool {
    if is_unc_or_device_path(candidate) || !candidate.is_absolute() || candidate.is_file() {
        return false;
    }
    // Reject raw traversal components regardless of whether the target already exists.
    if candidate
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    let Some(cand_norm) = canonicalize_logical_path(candidate) else {
        return false;
    };
    // Reject filesystem roots (e.g. C:\ or /).
    if Path::new(&cand_norm).parent().is_none() {
        return false;
    }
    if is_sensitive_os_dir(&cand_norm) {
        return false;
    }
    let Some(data_norm) = canonicalize_logical_path(data_root) else {
        return false;
    };
    let default_songs_norm = format!("{}/songs", data_norm.trim_end_matches('/'));
    // Reject data_root itself or its webview2 / credentials directories, while allowing <data_root>/Songs.
    if is_path_inside_norm(&data_norm, &cand_norm)
        && !is_path_inside_norm(&default_songs_norm, &cand_norm)
    {
        return false;
    }
    if is_path_inside_norm(&cand_norm, &data_norm) {
        return false;
    }
    true
}

#[tauri::command]
pub fn get_bootstrap_info(state: State<'_, Arc<AppState>>) -> BootstrapInfo {
    let settings = state.settings.read().map(|g| g.clone()).unwrap_or_default();
    BootstrapInfo {
        save_recovery_failed: state.save_recovery_failed,
        catalog_difficulty_paging: true,
        port: state.server.port,
        origin: state.server.origin(),
        used_preferred_port: state.server.used_preferred_port,
        data_root: state.data_root.to_string_lossy().replace('\\', "/"),
        api_base: state
            .auth
            .origin()
            .as_str()
            .trim_end_matches('/')
            .to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        settings,
        auth: state.auth.snapshot(),
    }
}

#[tauri::command]
pub fn get_settings(state: State<'_, Arc<AppState>>) -> ClientSettings {
    state.settings.read().map(|g| g.clone()).unwrap_or_default()
}

fn merge_settings(
    current: &ClientSettings,
    patch: ClientSettingsPatch,
    data_root: &Path,
    approved_analyzers: &Mutex<HashSet<PathBuf>>,
) -> Result<ClientSettings, String> {
    let mut next = patch.merge(current.clone());
    if next.timing_analyzer_exe_path != current.timing_analyzer_exe_path
        && !next.timing_analyzer_exe_path.is_empty()
    {
        let exe = validated_exe(Path::new(&next.timing_analyzer_exe_path))?;
        if !approved_analyzers
            .lock()
            .map_err(|_| "分析器审批锁异常")?
            .contains(&exe)
        {
            return Err("请通过原生文件选择器或自动检测授权分析器".into());
        }
        next.timing_analyzer_exe_path = exe.to_str().ok_or("无效的分析器路径")?.to_owned();
    }
    for (new, old, label, validate) in [
        (
            &next.local_songs_folder,
            &current.local_songs_folder,
            "Songs",
            is_safe_songs_root as fn(&Path, &Path) -> bool,
        ),
        (
            &next.local_skins_folder,
            &current.local_skins_folder,
            "Skins",
            is_safe_skins_root,
        ),
        (
            &next.local_saved_songs_folder,
            &current.local_saved_songs_folder,
            "本地保存",
            is_safe_saved_songs_root,
        ),
    ] {
        if new != old && !new.is_empty() && !validate(Path::new(new), data_root) {
            return Err(format!(
                "{label}目录不可用，请选择有效的文件夹，避开磁盘根目录和客户端受保护目录"
            ));
        }
    }
    Ok(next)
}

#[tauri::command]
pub async fn pick_local_folder_cmd(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    title: String,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut dialog = app.dialog().file().set_title(&title);
    if let Some(raw_default) = default_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = Path::new(raw_default);
        if !is_unc_or_device_path(p) && p.is_dir() {
            dialog = dialog.set_directory(p);
        }
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx.await.map_err(|_| "目录选择弹窗已取消".to_string())?;
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path_buf = file_path
        .into_path()
        .map_err(|e| format!("无法读取所选目录：{e}"))?;
    if is_unc_or_device_path(&path_buf) {
        return Err("不支持网络 UNC 或设备路径".to_string());
    }
    state.approve_settings_root(&path_buf);
    Ok(Some(path_buf.to_string_lossy().replace('\\', "/")))
}

fn approve_analyzer(
    approved_analyzers: &Mutex<HashSet<PathBuf>>,
    path: &Path,
) -> Result<String, String> {
    let path = validated_exe(path)?;
    let name = path.to_str().ok_or("无效的分析器路径")?.to_owned();
    approved_analyzers
        .lock()
        .map_err(|_| "分析器审批锁异常")?
        .insert(path);
    Ok(name)
}

#[tauri::command]
pub fn detect_timing_analyzer_exe_cmd(state: State<'_, Arc<AppState>>) -> Option<String> {
    let songs = state.settings.read().ok()?.local_songs_folder.clone();
    let path = detect_timing_analyzer_exe(&songs)?;
    approve_analyzer(&state.approved_analyzers, Path::new(&path)).ok()
}

#[tauri::command]
pub async fn pick_timing_analyzer_exe_cmd(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    title: String,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut dialog = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("Executable", &["exe"]);
    if let Some(default) = default_path
        .as_deref()
        .and_then(|p| canonical_local(Path::new(p.trim())).ok())
    {
        if default.is_dir() {
            dialog = dialog.set_directory(default);
        } else if let Some(parent) = default.parent() {
            dialog = dialog.set_directory(parent);
        }
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.pick_file(move |picked| {
        let _ = tx.send(picked);
    });
    let Some(picked) = rx.await.map_err(|_| "文件选择弹窗已关闭")? else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|e| format!("无法读取所选文件：{e}"))?;
    approve_analyzer(&state.approved_analyzers, &path).map(Some)
}

fn approved_analyzer(
    path: &Path,
    settings: &ClientSettings,
    approved: &HashSet<PathBuf>,
) -> Result<PathBuf, String> {
    let exe = validated_exe(path)?;
    if approved.contains(&exe)
        || validated_exe(Path::new(&settings.timing_analyzer_exe_path))
            .ok()
            .as_ref()
            == Some(&exe)
        || detect_timing_analyzer_exe(&settings.local_songs_folder)
            .as_deref()
            .map(Path::new)
            == Some(&exe)
    {
        return Ok(exe);
    }
    Err("请先选择、自动探测或保存分析器路径".into())
}

fn approved_audio_path(
    path: &Path,
    settings: &ClientSettings,
    data_root: &Path,
    default_saved_root: &Path,
    launch: &BoundedApprovalSet,
    loaded: &HashSet<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    if !local_path_syntax(path) {
        return Err("音频必须使用本地绝对路径".into());
    }
    match fs::metadata(path) {
        Ok(meta) if !meta.is_file() => return Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法读取音频文件：{e}")),
        Ok(_) => {}
    }
    let audio = canonical_local(path)?;
    if !crate::files::is_beatmap_audio(&audio) {
        return Err("请选择谱面音频文件（WAV、MP3、OGG 或 FLAC）".into());
    }
    let songs = Path::new(&settings.local_songs_folder);
    let in_root = |root: &Path| canonical_local(root).is_ok_and(|root| audio.starts_with(root));
    if loaded.contains(&audio)
        || normalize_approval_key(&audio).is_some_and(|key| launch.contains(&key))
        || (is_safe_songs_root(songs, data_root) && in_root(songs))
        || checked_saved_songs_root(
            data_root,
            default_saved_root,
            &settings.local_saved_songs_folder,
        )
        .is_ok_and(|saved| in_root(&saved))
    {
        return Ok(Some(audio));
    }
    Err("音频文件位于已批准的谱面或目录之外".into())
}

#[tauri::command]
pub async fn run_external_timing_analyzer_cmd(
    state: State<'_, Arc<AppState>>,
    exe_path: String,
    audio_path: Option<String>,
    wav_bytes_base64: Option<String>,
    known_bpm: Option<f64>,
) -> Result<ExternalTimingAnlyzResult, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let settings = state.settings.read().map_err(|_| "设置锁异常")?.clone();
        let exe = {
            let approved = state
                .approved_analyzers
                .lock()
                .map_err(|_| "分析器审批锁异常")?;
            approved_analyzer(Path::new(exe_path.trim()), &settings, &approved)?
        };
        let audio = match audio_path
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
        {
            Some(path) => {
                let launch = state
                    .approved_launch_files
                    .lock()
                    .map_err(|_| "文件审批锁异常")?;
                let loaded = state
                    .loaded_beatmap_audio
                    .lock()
                    .map_err(|_| "音频路径锁异常")?;
                approved_audio_path(
                    Path::new(path),
                    &settings,
                    &state.data_root,
                    &state.default_saved_songs_root,
                    &launch,
                    &loaded,
                )?
            }
            None => None,
        };
        run_timing_anlyz(
            &exe,
            audio.as_deref(),
            wav_bytes_base64.as_deref(),
            known_bpm,
        )
    })
    .await
    .map_err(|e| format!("分析器任务失败：{e}"))?
}

#[tauri::command]
pub fn save_settings(
    state: State<'_, Arc<AppState>>,
    settings: ClientSettingsPatch,
    only_if_songs_unset: Option<bool>,
) -> Result<ClientSettings, String> {
    let mut current = state.settings.write().map_err(|_| "设置锁异常")?;
    if only_if_songs_unset == Some(true) && !current.local_songs_folder.is_empty() {
        return Ok(current.clone());
    }
    let next = merge_settings(
        &current,
        settings,
        &state.data_root,
        &state.approved_analyzers,
    )?;
    for (new, old) in [
        (&next.local_songs_folder, &current.local_songs_folder),
        (&next.local_skins_folder, &current.local_skins_folder),
        (
            &next.local_saved_songs_folder,
            &current.local_saved_songs_folder,
        ),
    ] {
        if new != old && !new.is_empty() && !state.is_settings_root_approved(Path::new(new)) {
            return Err("请通过原生目录选择器或自动检测设置本地目录".to_string());
        }
    }
    if next != *current {
        save_settings_atomic(&state.data_root, &next)?;
        if next.local_songs_folder != current.local_songs_folder {
            if let Some(scan) = state
                .scan_cancel
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take()
            {
                scan.store(true, Ordering::Release);
            }
            state.close_beatmap_reader_for(BeatmapRootKind::Songs as usize);
            state
                .beatmap_catalogs
                .write()
                .unwrap_or_else(|e| e.into_inner())[BeatmapRootKind::Songs as usize] = None;
            state.server.set_songs_folder(&next.local_songs_folder);
        }
        if next.local_saved_songs_folder != current.local_saved_songs_folder {
            if let Some(scan) = state
                .scan_cancel
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take()
            {
                scan.store(true, Ordering::Release);
            }
            state.close_beatmap_reader_for(BeatmapRootKind::Saved as usize);
            state
                .beatmap_catalogs
                .write()
                .unwrap_or_else(|e| e.into_inner())[BeatmapRootKind::Saved as usize] = None;
            let saved_str = checked_saved_songs_root(
                &state.data_root,
                &state.default_saved_songs_root,
                &next.local_saved_songs_folder,
            )
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
            state.server.set_saved_songs_folder(&saved_str);
        }
        if next.local_skins_folder != current.local_skins_folder {
            state.server.set_skins_folder(&next.local_skins_folder);
        }
        *current = next;
    }
    Ok(current.clone())
}

#[tauri::command]
pub fn auth_get_state(state: State<'_, Arc<AppState>>) -> AuthStateSnapshot {
    state.auth.snapshot()
}

#[tauri::command]
pub async fn auth_refresh_user(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<AuthStateSnapshot, String> {
    let snap = state.auth.refresh_user().await?;
    let _ = app.emit("hsb://auth-changed", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn auth_start_login(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    attempt_id: Option<String>,
) -> Result<LoginStartResult, String> {
    let attempt_id = attempt_id.unwrap_or_default();
    let (result, token) = state.auth.start_pkce_login(&attempt_id).await?;
    let auth = state.auth.clone();
    let app_clone = app.clone();
    tokio::spawn(async move {
        let mut delay_ms = 5000u64;
        loop {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            let Some((event, next_delay)) = auth.poll_pkce_once(token).await else {
                break;
            };
            let _ = app_clone.emit(
                "hsb://login-poll",
                serde_json::json!({
                    "attemptId": &attempt_id,
                    "status": &event.status,
                    "message": &event.message,
                    "finished": event.finished,
                    "success": event.success,
                }),
            );
            if event.finished {
                if event.success {
                    let snap = auth.snapshot();
                    let _ = app_clone.emit("hsb://auth-changed", &snap);
                }
                break;
            }
            delay_ms = next_delay.max(2000);
        }
    });
    Ok(result)
}

#[tauri::command]
pub fn auth_cancel_login(state: State<'_, Arc<AppState>>, attempt_id: Option<String>) {
    state
        .auth
        .cancel_login(attempt_id.as_deref().unwrap_or_default());
}

#[tauri::command]
pub async fn auth_logout(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<AuthStateSnapshot, String> {
    let result = state.auth.logout().await;
    let _ = app.emit("hsb://auth-changed", state.auth.snapshot());
    result
}

#[tauri::command]
pub fn detect_osu_songs_folder_cmd(state: State<'_, Arc<AppState>>) -> Option<String> {
    let skins = state
        .settings
        .read()
        .map(|s| s.local_skins_folder.clone())
        .unwrap_or_default();
    let detected = suggested_local_songs_folder(&skins);
    if let Some(ref path) = detected {
        state.approve_settings_root(Path::new(path));
    }
    detected
}

#[tauri::command]
pub fn detect_osu_skins_folder_cmd(state: State<'_, Arc<AppState>>) -> String {
    let songs = state
        .settings
        .read()
        .map(|s| s.local_songs_folder.clone())
        .unwrap_or_default();
    let detected = suggested_local_skins_folder(&songs);
    if !detected.is_empty() {
        state.approve_settings_root(Path::new(&detected));
    }
    detected
}

#[tauri::command]
pub fn cancel_beatmap_scan(state: State<'_, Arc<AppState>>) {
    if let Ok(guard) = state.scan_cancel.lock() {
        if let Some(flag) = guard.as_ref() {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

impl BeatmapScanResponse {
    fn cancelled(skipped: usize) -> Self {
        Self {
            total_sets: 0,
            total_diffs: 0,
            skipped,
            cancelled: true,
            error: String::new(),
            db_ready: false,
            changed: false,
            revision: 0,
        }
    }
}

#[tauri::command]
pub async fn scan_local_beatmaps_cmd(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    songs_folder: String,
    request_id: Option<u64>,
) -> Result<BeatmapScanResponse, String> {
    let root_clean = songs_folder.trim().replace('\\', "/");
    let kind = state.resolve_configured_beatmap_root(&root_clean)?;
    let idx = kind as usize;
    let is_saved = kind == BeatmapRootKind::Saved;

    if is_saved && !Path::new(&root_clean).is_dir() {
        let rev = state.next_beatmap_revision();
        state.close_beatmap_reader_for(idx);
        let empty_cat = Arc::new(BeatmapCatalog::from_rows(
            root_clean,
            rev,
            false,
            Vec::new(),
        ));
        if let Ok(mut guard) = state.beatmap_catalogs.write() {
            guard[idx] = Some(empty_cat);
        }
        return Ok(BeatmapScanResponse {
            total_sets: 0,
            total_diffs: 0,
            skipped: 0,
            cancelled: false,
            error: String::new(),
            db_ready: false,
            changed: true,
            revision: rev,
        });
    }

    // A late request from the previous directory must not supersede the new scan.
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let _kind = state.resolve_configured_beatmap_root(&root_clean)?;
        let mut guard = state
            .scan_cancel
            .lock()
            .map_err(|_| "扫描状态锁异常".to_string())?;
        if let Some(prev) = guard.replace(cancel_flag.clone()) {
            prev.store(true, Ordering::Relaxed);
        }
    }

    let db_path = state.beatmap_db_path_for(is_saved);
    let allow_db = !is_path_inside(Path::new(&root_clean), &state.data_root) || is_saved;
    let db_opt = if allow_db {
        Some(db_path.clone())
    } else {
        None
    };
    let app_clone = app.clone();
    let root_for_scan = root_clean.clone();
    let cancel_for_scan = cancel_flag.clone();
    let state_for_scan = state.inner().clone();

    let scan_output = tokio::task::spawn_blocking(move || {
        // Only one scanner can replace or update the shared database at a time.
        let _io = state_for_scan
            .index_io
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let osu_db_fp = stable_cache_fingerprint(Path::new(&root_for_scan));
        let root_for_cache = root_for_scan.clone();
        let cancel_for_cache = cancel_for_scan.clone();
        let load_cache = move || {
            read_stable_beatmap_cache(Path::new(&root_for_cache), || {
                cancel_for_cache.load(Ordering::Relaxed)
            })
        };

        let app_prog = app_clone.clone();
        let app_prev = app_clone.clone();
        let c_flag = cancel_for_scan.clone();
        let c_prev = cancel_for_scan.clone();
        let state_close = state_for_scan.clone();
        let state_prev = state_for_scan.clone();
        let root_prev = root_for_scan.clone();
        let root_prog = root_for_scan.clone();

        let mut last_prog_emit = Instant::now() - PROGRESS_THROTTLE;
        let mut preview_emitted = false;

        scan_local_beatmaps_smart(
            &root_for_scan,
            db_opt.as_deref(),
            Some(&osu_db_fp),
            load_cache,
            move || c_flag.load(Ordering::Relaxed),
            Some(move || {
                // Close active read-only FTS5 reader right before actual SQLite write on Windows.
                state_close.close_beatmap_reader_for(idx);
            }),
            Some(move |enumerated: usize| {
                if last_prog_emit.elapsed() >= PROGRESS_THROTTLE {
                    last_prog_emit = Instant::now();
                    let _ = app_prog.emit(
                        "hsb://beatmap-scan-progress",
                        BeatmapScanProgressEvent {
                            request_id,
                            songs_folder: root_prog.clone(),
                            enumerated,
                            preview_ready: false,
                        },
                    );
                }
            }),
            Some(move |batch: &[DifficultyRow]| {
                if preview_emitted || c_prev.load(Ordering::Relaxed) || batch.is_empty() {
                    return;
                }
                preview_emitted = true;
                let rev = state_prev.next_beatmap_revision();
                let preview_cat = Arc::new(BeatmapCatalog::from_rows(
                    root_prev.clone(),
                    rev,
                    true,
                    batch.to_vec(),
                ));
                let installed = if let Ok(mut guard) = state_prev.beatmap_catalogs.write() {
                    let keep_existing = guard[idx]
                        .as_ref()
                        .map(|c| same_songs_root(&c.root, &root_prev) && !c.is_preview)
                        .unwrap_or(false);
                    if keep_existing || c_prev.load(Ordering::Acquire) {
                        false
                    } else {
                        guard[idx] = Some(preview_cat);
                        true
                    }
                } else {
                    false
                };
                if installed {
                    let _ = app_prev.emit(
                        "hsb://beatmap-scan-progress",
                        BeatmapScanProgressEvent {
                            request_id,
                            songs_folder: root_prev.clone(),
                            enumerated: 0,
                            preview_ready: true,
                        },
                    );
                }
            }),
        )
    })
    .await
    .map_err(|e| format!("扫描线程异常：{e}"))?;

    if scan_output.cancelled || cancel_flag.load(Ordering::Relaxed) {
        return Ok(BeatmapScanResponse::cancelled(scan_output.skipped));
    }

    if !scan_output.error.is_empty() {
        return Ok(BeatmapScanResponse {
            total_sets: 0,
            total_diffs: 0,
            skipped: scan_output.skipped,
            cancelled: false,
            error: scan_output.error,
            db_ready: false,
            changed: false,
            revision: 0,
        });
    }

    // A no-op scan compares disk with SQLite, not with the existing catalog.
    // Reuse only if the catalog kept its exact reader through the scan.
    if !scan_output.rows_changed {
        let _kind = state.resolve_configured_beatmap_root(&root_clean)?;
        let _scan = state.scan_cancel.lock().map_err(|_| "扫描状态锁异常")?;
        if cancel_flag.load(Ordering::Acquire) {
            return Ok(BeatmapScanResponse::cancelled(scan_output.skipped));
        }
        if let Ok(guard) = state.beatmap_catalogs.read() {
            if let Some(existing) = guard[idx].as_ref().filter(|c| c.can_reuse(&root_clean)) {
                return Ok(BeatmapScanResponse {
                    total_sets: existing.total_sets(),
                    total_diffs: existing.total_diffs(),
                    skipped: scan_output.skipped,
                    cancelled: false,
                    error: String::new(),
                    db_ready: true,
                    changed: false,
                    revision: existing.revision,
                });
            }
        }
    }
    let may_attach_reader = allow_db && (scan_output.db_updated || !scan_output.rows_changed);

    let root_for_cat = root_clean.clone();
    let rev = state.next_beatmap_revision();
    let catalog = tokio::task::spawn_blocking(move || {
        Arc::new(BeatmapCatalog::from_rows(
            root_for_cat,
            rev,
            false,
            scan_output.rows,
        ))
    })
    .await
    .map_err(|e| format!("构建谱面索引失败：{e}"))?;

    let _kind = state.resolve_configured_beatmap_root(&root_clean)?;
    let _scan = state.scan_cancel.lock().map_err(|_| "扫描状态锁异常")?;
    if cancel_flag.load(Ordering::Acquire) {
        return Ok(BeatmapScanResponse::cancelled(scan_output.skipped));
    }
    if may_attach_reader {
        if let Ok(conn) = open_readonly_validated(&db_path, &root_clean) {
            catalog.attach_reader(conn);
        }
    }
    let db_ready = catalog.db_ready();
    let total_sets = catalog.total_sets();
    let total_diffs = catalog.total_diffs();
    if let Ok(mut guard) = state.beatmap_catalogs.write() {
        guard[idx] = Some(catalog);
    }

    Ok(BeatmapScanResponse {
        total_sets,
        total_diffs,
        skipped: scan_output.skipped,
        cancelled: false,
        error: String::new(),
        db_ready,
        changed: true,
        revision: rev,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn query_local_beatmap_page_cmd(
    state: State<'_, Arc<AppState>>,
    songs_folder: String,
    expression: String,
    mode_filter: i32,
    status_filter: u8,
    sort_by: String,
    offset: usize,
    limit: usize,
) -> Result<BeatmapPageResponse, String> {
    query_local_beatmap_page(
        state,
        songs_folder,
        expression,
        mode_filter,
        status_filter,
        sort_by,
        offset,
        limit,
        false,
    )
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn query_local_beatmap_summary_page_cmd(
    state: State<'_, Arc<AppState>>,
    songs_folder: String,
    expression: String,
    mode_filter: i32,
    status_filter: u8,
    sort_by: String,
    offset: usize,
    limit: usize,
) -> Result<BeatmapPageResponse<BeatmapSetSummaryDto>, String> {
    query_local_beatmap_page(
        state,
        songs_folder,
        expression,
        mode_filter,
        status_filter,
        sort_by,
        offset,
        limit,
        true,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn query_local_beatmap_page<G: From<Arc<IndexedBeatmapSet>> + Send + 'static>(
    state: State<'_, Arc<AppState>>,
    songs_folder: String,
    expression: String,
    mode_filter: i32,
    status_filter: u8,
    sort_by: String,
    offset: usize,
    limit: usize,
    publish: bool,
) -> Result<BeatmapPageResponse<G>, String> {
    let root_clean = songs_folder.trim().replace('\\', "/");
    if state.resolve_configured_beatmap_root(&root_clean).is_err() {
        return Ok(BeatmapPageResponse {
            sets: Vec::new(),
            total_sets: 0,
            total_diffs: 0,
            cache_hit: false,
            db_ready: false,
            is_preview: false,
            revision: 0,
            error: String::new(),
            used_fts: false,
        });
    };
    let state_arc = state.inner().clone();
    let sort_key = SortKey::parse(&sort_by);
    tokio::task::spawn_blocking(move || {
        let Some(catalog) = state_arc.warm_load_beatmap_catalog(&root_clean) else {
            return Ok(BeatmapPageResponse {
                sets: Vec::new(),
                total_sets: 0,
                total_diffs: 0,
                cache_hit: false,
                db_ready: false,
                is_preview: false,
                revision: 0,
                error: String::new(),
                used_fts: false,
            });
        };

        let _kind = state_arc.resolve_configured_beatmap_root(&root_clean)?;
        let query = |conn: Option<&rusqlite::Connection>| {
            catalog.query_page(
                conn,
                &expression,
                mode_filter,
                status_filter,
                sort_key,
                offset,
                limit,
            )
        };
        let out = if expression.trim().is_empty() {
            query(None)
        } else {
            catalog.with_reader(query)
        }?;
        let db_ready = catalog.db_ready();

        if publish {
            catalog.publish_groups(&expression, mode_filter, status_filter, sort_key, &out.sets)?;
        }
        Ok(BeatmapPageResponse {
            sets: out.sets.into_iter().map(Into::into).collect(),
            total_sets: out.total_sets,
            total_diffs: out.total_diffs,
            cache_hit: true,
            db_ready,
            is_preview: catalog.is_preview,
            revision: catalog.revision,
            error: out.error,
            used_fts: out.used_fts,
        })
    })
    .await
    .map_err(|e| format!("查询本地谱面失败：{e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn query_local_beatmap_difficulty_page_cmd(
    state: State<'_, Arc<AppState>>,
    songs_folder: String,
    expression: String,
    mode_filter: i32,
    status_filter: u8,
    sort_by: String,
    set_key: String,
    revision: u64,
    offset: usize,
    limit: usize,
    path: Option<String>,
    recommended: Option<bool>,
) -> Result<BeatmapDifficultyPageResponse, String> {
    let root = songs_folder.trim().replace('\\', "/");
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let catalog = state
            .resolve_configured_beatmap_root(&root)
            .ok()
            .and_then(|kind| {
                state
                    .beatmap_catalogs
                    .read()
                    .ok()?
                    .get(kind as usize)?
                    .clone()
            });
        local_difficulty_page(
            catalog.as_deref(),
            &root,
            revision,
            &expression,
            mode_filter,
            status_filter,
            SortKey::parse(&sort_by),
            &set_key,
            offset,
            limit,
            path.as_deref(),
            recommended.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("查询本地谱面难度失败：{e}"))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn local_difficulty_page(
    catalog: Option<&BeatmapCatalog>,
    root: &str,
    revision: u64,
    expression: &str,
    mode: i32,
    status: u8,
    sort: SortKey,
    set_key: &str,
    offset: usize,
    limit: usize,
    path: Option<&str>,
    recommended: bool,
) -> BeatmapDifficultyPageResponse {
    let catalog = catalog.filter(|cat| same_songs_root(&cat.root, root));
    let Some(group) = catalog
        .filter(|cat| cat.revision == revision)
        .and_then(|cat| cat.published_group(expression, mode, status, sort, set_key))
    else {
        return BeatmapDifficultyPageResponse {
            revision: catalog.map_or(0, |c| c.revision),
            offset: 0,
            total_diffs: 0,
            difficulties: vec![],
            error: "stale_catalog",
        };
    };
    let rows = &group.difficulties;
    let limit = limit.clamp(1, 32);
    // Preserve the mascot's first highest-rated standard difficulty (any mode if no standard exists).
    let best = recommended.then(|| {
        rows.iter().enumerate().fold(0, |best, (i, row)| {
            let old = &rows[best];
            if (row.mode == 0 && old.mode != 0)
                || ((row.mode == 0) == (old.mode == 0)
                    && row.stars.unwrap_or(-1.0) > old.stars.unwrap_or(-1.0))
            {
                i
            } else {
                best
            }
        })
    });
    let start = best
        .or_else(|| path.and_then(|path| rows.iter().position(|row| row.path == path)))
        .map_or_else(|| offset.min(rows.len()), |i| i / limit * limit);
    let end = start.saturating_add(limit).min(rows.len());
    BeatmapDifficultyPageResponse {
        revision,
        offset: start,
        total_diffs: rows.len(),
        difficulties: rows[start..end].to_vec(),
        error: "",
    }
}

#[tauri::command]
pub async fn query_local_beatmaps_cmd(
    state: State<'_, Arc<AppState>>,
    songs_folder: String,
    expression: String,
    mode_filter: i32,
    status_filter: u8,
) -> Result<BeatmapQueryResponse, String> {
    let root_clean = songs_folder.trim().replace('\\', "/");
    let state_arc = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let catalog = state_arc
            .warm_load_beatmap_catalog(&root_clean)
            .ok_or_else(|| "本地谱面索引尚未就绪，请先扫描".to_string())?;
        let out = catalog.with_reader(|conn| {
            catalog.query_paths(conn, &expression, mode_filter, status_filter)
        })?;
        Ok(BeatmapQueryResponse {
            paths: out.paths,
            error: out.error,
            used_fts: out.used_fts,
        })
    })
    .await
    .map_err(|e| format!("查询本地谱面失败：{e}"))?
}

fn validate_open_local_beatmap_path(
    path: &Path,
    data_root: &Path,
    default_saved_root: &Path,
    settings: &ClientSettings,
) -> Result<(), String> {
    if is_unc_or_device_path(path) {
        return Err("不支持打开网络 UNC 或设备路径".to_string());
    }
    let is_osu = path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("osu"));
    if !is_osu {
        return Err("仅允许打开 .osu 谱面文件".to_string());
    }
    let in_songs = !settings.local_songs_folder.is_empty() && {
        let root = Path::new(&settings.local_songs_folder);
        is_safe_songs_root(root, data_root) && is_path_inside(root, path)
    };
    let in_saved = checked_saved_songs_root(
        data_root,
        default_saved_root,
        &settings.local_saved_songs_folder,
    )
    .is_ok_and(|root| root.is_dir() && is_path_inside(&root, path));
    if !in_songs && !in_saved {
        return Err("仅允许打开已配置 Songs 或本地保存目录内的 .osu 谱面".to_string());
    }
    Ok(())
}

// An import can be cancelled after packaging. Each generation retains its own
// original bytes, even when another import targets exactly the same folder.
fn remember_approved_source(
    sources: &mut BTreeMap<u64, ApprovedBeatmapSource>,
    generation: u64,
    folder: String,
    osu_digests: OsuDigests,
) {
    if sources.len() >= 128 {
        sources.pop_first();
    }
    sources.insert(
        generation,
        ApprovedBeatmapSource {
            folder,
            osu_digests,
        },
    );
}

async fn pack_loaded_beatmap(
    state: &AppState,
    path: PathBuf,
    source_folder: Option<&str>,
) -> Result<((String, Vec<u8>, String), Option<u64>), String> {
    let source = source_folder.and_then(|folder| normalize_approval_key(Path::new(folder)));
    let packed = tokio::task::spawn_blocking(move || pack_local_osu_with_audio(&path))
        .await
        .map_err(|e| format!("打包谱面任务失败：{e}"))??;
    if let Some(audio) = packed.audio {
        state
            .loaded_beatmap_audio
            .lock()
            .map_err(|_| "音频路径锁异常")?
            .insert(audio);
    }
    let source_generation = if let Some(key) = source {
        let mut sources = state
            .approved_beatmap_sources
            .lock()
            .map_err(|_| "谱面源目录审批锁异常")?;
        let generation = state
            .approved_beatmap_source_gen
            .fetch_add(1, Ordering::Relaxed)
            + 1;
        remember_approved_source(&mut sources, generation, key, packed.original_osu_digests);
        Some(generation)
    } else {
        None
    };
    Ok((packed.archive, source_generation))
}

#[tauri::command]
pub async fn open_local_beatmap_in_editor(
    state: State<'_, Arc<AppState>>,
    osu_path: String,
) -> Result<LocalImportPayload, String> {
    let path = PathBuf::from(osu_path);
    let local_folder_name = {
        let settings = state.settings.read().map_err(|_| "设置锁异常")?;
        validate_open_local_beatmap_path(
            &path,
            &state.data_root,
            &state.default_saved_songs_root,
            &settings,
        )?;
        checked_saved_songs_root(
            &state.data_root,
            &state.default_saved_songs_root,
            &settings.local_saved_songs_folder,
        )
        .ok()
        .and_then(|saved_root| fs::canonicalize(saved_root).ok())
        .and_then(|canon_root| {
            let parent = fs::canonicalize(path.parent()?).ok()?;
            if parent.parent() == Some(canon_root.as_path()) {
                parent.file_name().map(|n| n.to_string_lossy().into_owned())
            } else {
                None
            }
        })
    };
    let local_source_folder = if local_folder_name.is_none() {
        path.parent()
            .map(|parent| parent.to_string_lossy().replace('\\', "/"))
    } else {
        None
    };
    let local_folder_path = local_folder_name
        .as_ref()
        .and_then(|_| path.parent())
        .map(|p| p.to_string_lossy().into_owned());
    let ((archive_name, bytes, primary_osu_name), source_generation) =
        pack_loaded_beatmap(&state, path, local_source_folder.as_deref()).await?;
    let url = state
        .server
        .register_local_import(bytes, "application/octet-stream");
    Ok(LocalImportPayload {
        kind: "beatmap".to_string(),
        url,
        filename: archive_name,
        preferred_difficulty: Some(primary_osu_name),
        local_folder_name,
        local_folder_path,
        local_source_folder,
        source_generation,
    })
}

#[tauri::command]
pub async fn import_local_file_path(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<LocalImportPayload, String> {
    let p = PathBuf::from(&path);
    if is_unc_or_device_path(&p) {
        return Err("不支持打开网络 UNC 或设备路径".to_string());
    }
    if !state.consume_launch_file_approval(&p) {
        return Err("仅允许导入通过客户端启动参数授权打开的本地文件".to_string());
    }
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    match ext.as_str() {
        "osu" => {
            let (local_folder_name, local_source_folder) = {
                let settings = state.settings.read().map_err(|_| "设置锁异常")?;
                let saved_folder_name = checked_saved_songs_root(
                    &state.data_root,
                    &state.default_saved_songs_root,
                    &settings.local_saved_songs_folder,
                )
                .ok()
                .and_then(|saved_root| fs::canonicalize(saved_root).ok())
                .and_then(|canon_root| {
                    let parent = fs::canonicalize(p.parent()?).ok()?;
                    if parent.parent() == Some(canon_root.as_path()) {
                        parent.file_name().map(|n| n.to_string_lossy().into_owned())
                    } else {
                        None
                    }
                });
                if saved_folder_name.is_none() {
                    if let Some(parent) = p.parent() {
                        (None, Some(parent.to_string_lossy().replace('\\', "/")))
                    } else {
                        (None, None)
                    }
                } else {
                    (saved_folder_name, None)
                }
            };
            let local_folder_path = local_folder_name
                .as_ref()
                .and_then(|_| p.parent())
                .map(|p| p.to_string_lossy().into_owned());
            let ((archive_name, bytes, primary_osu_name), source_generation) =
                pack_loaded_beatmap(&state, p, local_source_folder.as_deref()).await?;
            let url = state
                .server
                .register_local_import(bytes, "application/octet-stream");
            Ok(LocalImportPayload {
                kind: "beatmap".to_string(),
                url,
                filename: archive_name,
                preferred_difficulty: Some(primary_osu_name),
                local_folder_name,
                local_folder_path,
                local_source_folder,
                source_generation,
            })
        }
        "osz" => {
            let (filename, bytes) =
                tokio::task::spawn_blocking(move || read_bounded_local_file(&p))
                    .await
                    .map_err(|e| format!("读取谱面失败：{e}"))??;
            let url = state
                .server
                .register_local_import(bytes, "application/octet-stream");
            Ok(LocalImportPayload {
                kind: "beatmap".to_string(),
                url,
                filename,
                preferred_difficulty: None,
                local_folder_name: None,
                local_folder_path: None,
                local_source_folder: None,
                source_generation: None,
            })
        }
        "osk" => {
            let (filename, bytes) =
                tokio::task::spawn_blocking(move || read_bounded_local_file(&p))
                    .await
                    .map_err(|e| format!("读取皮肤失败：{e}"))??;
            let url = state
                .server
                .register_local_import(bytes, "application/octet-stream");
            Ok(LocalImportPayload {
                kind: "skin".to_string(),
                url,
                filename,
                preferred_difficulty: None,
                local_folder_name: None,
                local_folder_path: None,
                local_source_folder: None,
                source_generation: None,
            })
        }
        _ => Err("仅支持导入 .osz / .osu 谱面或 .osk 皮肤文件".to_string()),
    }
}

pub(crate) fn choose_default_saved_songs_root(
    data_root: &Path,
    exe_dir: Option<&Path>,
    has_custom_data_dir: bool,
) -> PathBuf {
    if !has_custom_data_dir {
        if let Some(dir) = exe_dir {
            let candidate = dir.join("Songs");
            if is_safe_saved_songs_root(&candidate, data_root) {
                return candidate;
            }
        }
    }
    data_root.join("Songs")
}

pub(crate) fn resolve_default_saved_songs_root(
    data_root: &Path,
    has_custom_data_dir: bool,
) -> PathBuf {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    choose_default_saved_songs_root(data_root, exe_dir.as_deref(), has_custom_data_dir)
}

pub(crate) fn checked_saved_songs_root(
    data_root: &Path,
    default_saved_root: &Path,
    configured: &str,
) -> Result<PathBuf, String> {
    let root = resolve_saved_songs_root(default_saved_root, configured);
    if !is_safe_saved_songs_root(&root, data_root) {
        return Err("本地保存目录不可用，请在设置中重新选择文件夹".to_string());
    }
    Ok(root)
}

#[tauri::command]
pub fn get_saved_songs_folder_cmd(state: State<'_, Arc<AppState>>) -> String {
    let configured = state
        .settings
        .read()
        .map(|g| g.local_saved_songs_folder.clone())
        .unwrap_or_default();
    resolve_saved_songs_root(&state.default_saved_songs_root, &configured)
        .to_string_lossy()
        .replace('\\', "/")
}

fn source_target_allowed(
    target_dir: &Path,
    data_root: &Path,
    default_saved_root: &Path,
    settings: &ClientSettings,
    approved: bool,
) -> bool {
    approved
        && is_safe_songs_root(target_dir, data_root)
        && is_not_settings_root(target_dir, default_saved_root, settings)
}

fn is_not_settings_root(
    target_dir: &Path,
    default_saved_root: &Path,
    settings: &ClientSettings,
) -> bool {
    let Some(key) = normalize_approval_key(target_dir) else {
        return false;
    };
    ![
        Path::new(&settings.local_songs_folder),
        Path::new(&settings.local_skins_folder),
        Path::new(&settings.local_saved_songs_folder),
        default_saved_root,
    ]
    .into_iter()
    .filter_map(normalize_approval_key)
    .any(|root| root == key)
}

// The same folder may have been reopened with a different audio group during the write.
fn extend_approved_source_if_same_gen(
    sources: &mut BTreeMap<u64, ApprovedBeatmapSource>,
    key: &str,
    expected_gen: u64,
    written: &OsuDigests,
) -> bool {
    let Some(approved) = sources.get_mut(&expected_gen) else {
        return false;
    };
    if approved.folder != key {
        return false;
    }
    approved.osu_digests.extend(written.clone());
    true
}

#[tauri::command]
pub async fn save_local_beatmap_folder_cmd(
    state: State<'_, Arc<AppState>>,
    request: tauri::ipc::Request<'_>,
) -> Result<LocalSaveResult, String> {
    let zip_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("本地保存请求格式错误：需要二进制数据包".to_string());
        }
    };
    let header_str = |name: &str| -> Option<String> {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|raw| {
                percent_decode_str(raw)
                    .decode_utf8_lossy()
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty())
    };
    let suggested = header_str("x-hsb-suggested-folder").unwrap_or_else(|| "beatmap".to_string());
    let existing =
        header_str("x-hsb-bound-folder-path").or_else(|| header_str("x-hsb-existing-folder"));
    // The request body is the raw ZIP, so optional save arguments travel in headers.
    let force_new_folder = header_str("x-hsb-force-new-folder")
        .map(|value| value.parse::<bool>())
        .transpose()
        .map_err(|_| "新建谱面目录参数无效")?;
    let target_source =
        header_str("x-hsb-target-source-folder").filter(|_| force_new_folder != Some(true));

    if let Some(raw_source) = target_source {
        let target_dir = PathBuf::from(&raw_source);
        if is_unc_or_device_path(&target_dir) {
            return Err("不支持写入网络 UNC 或设备路径".to_string());
        }
        if !target_dir.is_dir() {
            return Err("源路径文件夹不存在，无法写入".to_string());
        }
        let key = normalize_approval_key(&target_dir).ok_or("源路径无效")?;
        let requested: HashSet<String> = serde_json::from_str(
            &header_str("x-hsb-source-osu-names").ok_or("缺少源谱面文件名清单，请重新打开谱面")?,
        )
        .map_err(|_| "源谱面文件名清单无效")?;
        let approval_gen = header_str("x-hsb-source-generation")
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&generation| generation > 0)
            .ok_or("缺少有效的源目录授权代次，请重新打开谱面")?;
        let requested_digests = {
            let settings = state.settings.read().map_err(|_| "设置锁异常")?;
            let sources = state
                .approved_beatmap_sources
                .lock()
                .map_err(|_| "谱面源目录审批锁异常")?;
            let approved = sources
                .get(&approval_gen)
                .filter(|source| source.folder == key);
            if !source_target_allowed(
                &target_dir,
                &state.data_root,
                &state.default_saved_songs_root,
                &settings,
                approved.is_some(),
            ) {
                return Err(
                    "源目录未经打开授权或属于受保护的根目录，请重新打开谱面或另存到客户端".into(),
                );
            }
            let approved = approved.ok_or("源目录授权已变化，请重新打开谱面")?;
            approved.requested_digests(&requested)?
        };
        let parent = target_dir
            .parent()
            .ok_or_else(|| "源路径无效".to_string())?
            .to_path_buf();
        let folder_name = target_dir
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| "源路径目录名无效".to_string())?
            .to_string();
        let data_root = state.data_root.clone();
        let saved = tokio::task::spawn_blocking(move || {
            save_beatmap_zip_to_source(
                &data_root,
                &parent,
                &target_dir,
                &requested_digests,
                &folder_name,
                &zip_bytes,
            )
        })
        .await
        .map_err(|e| format!("本地保存任务失败：{e}"))??;
        let mut sources = state
            .approved_beatmap_sources
            .lock()
            .map_err(|_| "谱面源目录审批锁异常")?;
        extend_approved_source_if_same_gen(
            &mut sources,
            &key,
            approval_gen,
            &saved.written_osu_digests,
        );
        return Ok(saved);
    }

    let settings = state.settings.read().map_err(|_| "设置锁异常")?.clone();
    let songs_root = checked_saved_songs_root(
        &state.data_root,
        &state.default_saved_songs_root,
        &settings.local_saved_songs_folder,
    )?;
    let data_root = state.data_root.clone();
    let default_saved_root = state.default_saved_songs_root.clone();
    tokio::task::spawn_blocking(move || {
        // A binding or set-ID match may select a different folder than the suggested name.
        save_beatmap_to_local_folder(
            &songs_root,
            existing.as_deref(),
            &suggested,
            &zip_bytes,
            force_new_folder,
            |target| {
                is_safe_saved_songs_root(target, &data_root)
                    && is_not_settings_root(target, &default_saved_root, &settings)
            },
        )
    })
    .await
    .map_err(|e| format!("本地保存任务失败：{e}"))?
}

#[tauri::command]
pub fn open_local_folder_cmd(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    path: Option<String>,
) -> Result<(), String> {
    let settings = state.settings.read().map(|g| g.clone()).unwrap_or_default();
    let saved_root = checked_saved_songs_root(
        &state.data_root,
        &state.default_saved_songs_root,
        &settings.local_saved_songs_folder,
    );

    let target = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some("__hitsound__") => {
            let root = state.hitsound_root.clone();
            fs::create_dir_all(&root).map_err(|e| format!("无法创建 Hitsound 目录：{e}"))?;
            root
        }
        Some(raw) => PathBuf::from(raw),
        None => {
            let saved_root = saved_root.as_ref().map_err(Clone::clone)?;
            fs::create_dir_all(saved_root).map_err(|e| format!("无法创建本地保存目录：{e}"))?;
            saved_root.clone()
        }
    };

    if is_unc_or_device_path(&target) || !target.is_dir() {
        return Err("目标文件夹不存在或路径不安全".to_string());
    }

    let allowed = saved_root
        .as_ref()
        .is_ok_and(|root| is_path_inside(root, &target))
        || (!settings.local_songs_folder.is_empty() && {
            let root = Path::new(&settings.local_songs_folder);
            is_safe_songs_root(root, &state.data_root) && is_path_inside(root, &target)
        })
        || (!settings.local_skins_folder.is_empty() && {
            let root = Path::new(&settings.local_skins_folder);
            is_safe_skins_root(root, &state.data_root) && is_path_inside(root, &target)
        })
        || (state.hitsound_root.is_dir() && is_path_inside(&state.hitsound_root, &target));
    if !allowed {
        return Err("仅允许打开已配置的本地目录".to_string());
    }

    let canon = fs::canonicalize(&target).map_err(|e| format!("无法解析目录路径：{e}"))?;
    let opener_path = canon.to_string_lossy().to_string();
    // Strip Windows extended-length \\?\ prefix if present so Explorer opens cleanly.
    let clean_path = opener_path
        .strip_prefix(r"\\?\")
        .unwrap_or(&opener_path)
        .to_string();
    app.opener()
        .open_path(clean_path, None::<&str>)
        .map_err(|e| format!("打开文件夹失败：{e}"))
}

#[tauri::command]
pub fn take_pending_launch_actions(state: State<'_, Arc<AppState>>) -> Vec<LaunchAction> {
    let actions = state
        .pending_launch
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default();
    if !actions.is_empty() {
        let drained_keys: Vec<String> = actions
            .iter()
            .filter_map(|action| match action {
                LaunchAction::OpenFile { path } => normalize_approval_key(Path::new(path)),
                LaunchAction::ShowPage { .. } => None,
            })
            .collect();
        if !drained_keys.is_empty() {
            if let Ok(mut approved) = state.approved_launch_files.lock() {
                approved.mark_pending_drained_keys(drained_keys);
            }
        }
    }
    actions
}

#[tauri::command]
pub async fn download_beatmap_archive_cmd(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    download_id: String,
    url: String,
    source_mode: Option<BeatmapDownloadSourceMode>,
) -> Result<BeatmapDownloadResult, String> {
    let clean_id = download_id.trim().to_string();
    if clean_id.is_empty() || clean_id.len() > 128 {
        return Err("无效的下载标识".to_string());
    }
    let effective_mode = source_mode.unwrap_or_else(|| {
        state
            .settings
            .read()
            .map(|g| g.beatmap_download_source_mode)
            .unwrap_or_default()
    });
    let client = state.beatmap_downloads.client();
    let cancel = state.beatmap_downloads.register(&clean_id);
    let app_for_progress = app.clone();
    let id_for_progress = clean_id.clone();

    let result = download_beatmap_archive(
        client,
        &url,
        effective_mode,
        Arc::clone(&cancel),
        move |loaded, total, speed_bytes_per_sec, source| {
            let _ = app_for_progress.emit(
                "hsb://beatmap-download-progress",
                &BeatmapDownloadProgressEvent {
                    download_id: id_for_progress.clone(),
                    loaded,
                    total,
                    speed_bytes_per_sec,
                    source: source.as_str().to_string(),
                },
            );
        },
    )
    .await;

    state.beatmap_downloads.unregister(&clean_id, &cancel);

    let outcome = result?;
    let import_url = state
        .server
        .register_local_import(outcome.bytes, "application/x-osu-beatmap-archive");
    Ok(BeatmapDownloadResult {
        import_url,
        filename: outcome.filename,
        url: outcome.url,
        resolved_url: outcome.resolved_url,
        set_id: outcome.set_id,
        beatmap_id: outcome.beatmap_id,
        source: outcome.source.as_str().to_string(),
        fallback_notice: outcome.fallback_notice,
    })
}

#[tauri::command]
pub fn cancel_beatmap_download_cmd(state: State<'_, Arc<AppState>>, download_id: String) {
    state.beatmap_downloads.cancel(download_id.trim());
}

#[tauri::command]
pub async fn download_user_sounds_cmd(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    download_id: String,
    username: String,
    items: Vec<UserSoundDownloadItem>,
) -> Result<UserSoundDownloadResult, String> {
    let clean_id = download_id.trim().to_string();
    if clean_id.is_empty() || clean_id.len() > 128 {
        return Err("无效的下载标识".to_string());
    }
    let hitsound_root = state.hitsound_root.clone();
    let client = state.user_sound_downloads.client();
    let cancel = state.user_sound_downloads.register(&clean_id)?;
    let app_for_progress = app.clone();
    let server_port = state.server.port;
    let session =
        DownloadSession::capture(state.server.session_token.clone(), Arc::clone(&state.auth));

    let result = download_user_sounds(
        DownloadTransport {
            client,
            server_port,
            session: session.clone(),
        },
        &hitsound_root,
        &username,
        clean_id.clone(),
        items,
        Arc::clone(&cancel),
        move |ev| {
            let _ = app_for_progress.emit("hsb://user-sounds-download-progress", &ev);
        },
    )
    .await;

    state.user_sound_downloads.finish(&clean_id, &cancel);
    let res = result?;
    if !res.indexed_items.is_empty() {
        let cache = Arc::clone(&state.local_sound_cache);
        let safe_user = sanitize_path_segment(&username, "user");
        let items_to_index = res.indexed_items.clone();
        let owner = session.clone();
        tokio::task::spawn_blocking(move || {
            owner.auth.while_current(owner.generation, || {
                cache.register_downloaded_items(&safe_user, &items_to_index)
            })?
        })
        .await
        .map_err(|e| e.to_string())??;
    }
    session.auth.while_current(session.generation, || res)
}

#[tauri::command]
pub fn cancel_user_sounds_download_cmd(state: State<'_, Arc<AppState>>, download_id: String) {
    state.user_sound_downloads.cancel(download_id.trim());
}

#[tauri::command]
pub async fn get_local_sound_cache_state_cmd(
    state: State<'_, Arc<AppState>>,
) -> Result<LocalSoundCacheStateResponse, String> {
    let cache = Arc::clone(&state.local_sound_cache);
    let current_user_id = state.auth.current_user_id();
    tokio::task::spawn_blocking(move || cache.snapshot_state(current_user_id))
        .await
        .map_err(|e| format!("读取本地音效索引失败：{e}"))
}

#[tauri::command]
pub async fn reconcile_local_user_sounds_cmd(
    state: State<'_, Arc<AppState>>,
    req: ReconcileLocalUserSoundsRequest,
) -> Result<ReconcileLocalUserSoundsResult, String> {
    let cache = Arc::clone(&state.local_sound_cache);
    tokio::task::spawn_blocking(move || cache.reconcile_user_sounds(req))
        .await
        .map_err(|e| format!("对账本地音效索引失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_reimport_cannot_authorize_an_old_project_to_overwrite_new_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let map = tmp.path().join("Map");
        fs::create_dir(&map).unwrap();
        let path = map.join("a.osu");
        let key = normalize_approval_key(&map).unwrap();
        let mut approvals = BTreeMap::new();
        let original = "[General]\nAudioFilename: song.mp3\n[Metadata]\nTitle: Original";
        let external = "[General]\nAudioFilename: song.mp3\n[Metadata]\nTitle: External";
        fs::write(&path, original).unwrap();
        let opened = pack_local_osu_with_audio(&path).unwrap();
        remember_approved_source(&mut approvals, 1, key.clone(), opened.original_osu_digests);
        fs::write(&path, external).unwrap();
        let cancelled = pack_local_osu_with_audio(&path).unwrap();
        remember_approved_source(&mut approvals, 2, key, cancelled.original_osu_digests);

        let requested = HashSet::from(["a.osu".to_owned()]);
        let allowed = approvals[&1].requested_digests(&requested).unwrap();
        let result = save_beatmap_zip_to_source(
            &tmp.path().join("data"),
            tmp.path(),
            &map,
            &allowed,
            "Map",
            &opened.archive.1,
        );
        assert!(result.unwrap_err().contains("外部程序修改"));
        assert_eq!(fs::read_to_string(&path).unwrap(), external);
    }

    #[test]
    fn source_save_receipts_only_extend_the_original_audio_group() {
        let key = "songs/set";
        let mut sources = BTreeMap::new();
        let original = OsuDigests::from([("a.osu".into(), [1; 32])]);
        let reopened = OsuDigests::from([("a.osu".into(), [2; 32]), ("b.osu".into(), [4; 32])]);
        remember_approved_source(&mut sources, 1, key.into(), original.clone());
        // A second packaging request has not been accepted by the editor.
        remember_approved_source(&mut sources, 2, key.into(), reopened.clone());
        let requested = HashSet::from(["A.OSU".into()]);
        assert_eq!(sources[&1].requested_digests(&requested).unwrap(), original);
        assert!(sources[&1]
            .requested_digests(&HashSet::from(["b.osu".into()]))
            .is_err());
        let written = OsuDigests::from([
            ("new.osu".to_owned(), [2; 32]),
            ("a.osu".to_owned(), [3; 32]),
        ]);
        assert!(extend_approved_source_if_same_gen(
            &mut sources,
            key,
            1,
            &written
        ));
        assert_eq!(sources[&1].osu_digests, written);
        assert_eq!(sources[&2].osu_digests, reopened);
        assert!(!extend_approved_source_if_same_gen(
            &mut sources,
            "songs/other",
            1,
            &written
        ));
        sources.remove(&1);
        assert!(!extend_approved_source_if_same_gen(
            &mut sources,
            key,
            1,
            &written
        ));
        assert_eq!(sources[&2].osu_digests, reopened);
    }

    #[test]
    fn analyzer_execution_requires_pick_setting_or_current_detection() {
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("custom.exe");
        fs::write(&exe, []).unwrap();
        let mut settings = ClientSettings::default();
        let mut approvals = HashSet::new();
        assert!(approved_analyzer(&exe, &settings, &approvals).is_err());
        approvals.insert(validated_exe(&exe).unwrap());
        assert!(approved_analyzer(&exe, &settings, &approvals).is_ok());
        approvals.clear();
        settings.timing_analyzer_exe_path = exe.display().to_string();
        assert!(approved_analyzer(&exe, &settings, &approvals).is_ok());
        settings.timing_analyzer_exe_path.clear();
        let songs = tmp.path().join("Songs");
        fs::create_dir(&songs).unwrap();
        settings.local_songs_folder = songs.display().to_string();
        let detected = tmp.path().join("TimingAnlyz.exe");
        fs::write(&detected, []).unwrap();
        assert!(approved_analyzer(&detected, &settings, &approvals).is_ok());
    }

    #[test]
    fn analyzer_setting_saves_existing_exe_and_can_clear_a_missing_one() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("analyzer.exe");
        let patch = |p: &str| ClientSettingsPatch {
            timing_analyzer_exe_path: Some(p.into()),
            ..Default::default()
        };
        let current = ClientSettings::default();
        let approvals = Mutex::new(HashSet::new());
        assert!(merge_settings(
            &current,
            patch("//host/share/tool.exe"),
            dir.path(),
            &approvals
        )
        .is_err());
        assert!(merge_settings(
            &current,
            patch(exe.to_str().unwrap()),
            dir.path(),
            &approvals
        )
        .is_err());
        fs::write(&exe, []).unwrap();
        assert!(
            merge_settings(
                &current,
                patch(exe.to_str().unwrap()),
                dir.path(),
                &approvals
            )
            .is_err(),
            "unapproved analyzer accepted"
        );
        approve_analyzer(&approvals, &exe).unwrap();
        let next = merge_settings(
            &current,
            patch(exe.to_str().unwrap()),
            dir.path(),
            &approvals,
        )
        .unwrap();
        assert_eq!(Path::new(&next.timing_analyzer_exe_path), exe);
        fs::remove_file(exe).unwrap();
        assert!(merge_settings(&next, patch(" "), dir.path(), &approvals)
            .unwrap()
            .timing_analyzer_exe_path
            .is_empty());
    }

    #[test]
    fn analyzer_audio_is_confined_to_roots_or_exact_file_grants() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let saved = tmp.path().join("Saved");
        let sibling = tmp.path().join("Songs-other");
        let data = tmp.path().join("Data");
        for dir in [&songs, &saved, &sibling, &data] {
            fs::create_dir(dir).unwrap();
        }
        let settings = ClientSettings {
            local_songs_folder: songs.display().to_string(),
            ..Default::default()
        };
        let mut loaded = HashSet::new();
        let mut launch = BoundedApprovalSet::new(256);
        let outside = sibling.join("song.ogg");
        let check = |p: &Path, launch: &BoundedApprovalSet, loaded: &HashSet<PathBuf>| {
            approved_audio_path(p, &settings, &data, &saved, launch, loaded)
        };
        for dir in [&songs, &saved] {
            let path = dir.join("song.ogg");
            fs::write(&path, []).unwrap();
            assert!(check(&path, &launch, &loaded).unwrap().is_some());
        }
        fs::write(&outside, []).unwrap();
        let non_audio = songs.join("settings.json");
        fs::write(&non_audio, []).unwrap();
        assert!(check(&non_audio, &launch, &loaded).is_err());
        #[cfg(windows)]
        let link = std::os::windows::fs::symlink_file(&outside, songs.join("link.ogg"));
        #[cfg(unix)]
        let link = std::os::unix::fs::symlink(&outside, songs.join("link.ogg"));
        #[cfg(any(windows, unix))]
        if link.is_ok() {
            assert!(check(&songs.join("link.ogg"), &launch, &loaded).is_err());
        }
        assert!(check(&outside, &launch, &loaded).is_err());
        assert!(check(&songs.join("../Songs-other/song.ogg"), &launch, &loaded).is_err());
        assert!(check(Path::new("//host/share/song.ogg"), &launch, &loaded).is_err());
        assert!(check(&songs.join("missing.ogg"), &launch, &loaded)
            .unwrap()
            .is_none());
        loaded.insert(canonical_local(&outside).unwrap());
        assert!(check(&outside, &launch, &loaded).unwrap().is_some());
        loaded.clear();
        launch.insert(normalize_approval_key(&outside).unwrap());
        assert!(check(&outside, &launch, &loaded).unwrap().is_some());
    }

    #[test]
    fn settings_patches_preserve_offline_folders_and_validate_only_new_paths() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("data");
        fs::create_dir(&data).unwrap();
        let current = ClientSettings {
            local_songs_folder: temp.path().join("offline-songs").display().to_string(),
            local_skins_folder: temp.path().join("offline-skins").display().to_string(),
            ..ClientSettings::default()
        };
        let patch = |value| serde_json::from_value::<ClientSettingsPatch>(value).unwrap();
        let approvals = Mutex::default();
        let first = merge_settings(
            &current,
            patch(serde_json::json!({"siteVolume": 47})),
            &data,
            &approvals,
        )
        .unwrap();
        let next = merge_settings(
            &first,
            patch(serde_json::json!({"width": 1024})),
            &data,
            &approvals,
        )
        .unwrap();
        assert_eq!(next.site_volume, 47);
        assert_eq!(next.local_songs_folder, current.local_songs_folder);
        assert_eq!(next.local_skins_folder, current.local_skins_folder);
        save_settings_atomic(&data, &next).unwrap();
        assert!(merge_settings(
            &next,
            patch(serde_json::json!({"localSongsFolder": data})),
            &data,
            &approvals
        )
        .is_err());
        assert_eq!(crate::settings::load_or_migrate_settings(&data), next);
        let cleared = merge_settings(
            &next,
            patch(serde_json::json!({"localSkinsFolder": ""})),
            &data,
            &approvals,
        )
        .unwrap();
        assert!(cleared.local_skins_folder.is_empty());
        assert_eq!(cleared.local_songs_folder, next.local_songs_folder);
    }

    #[test]
    fn validates_saved_songs_and_skins_roots_including_nonexistent_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let data_root = tmp.path().join("AppData");
        fs::create_dir_all(data_root.join("webview2")).unwrap();
        let external_songs = tmp.path().join("OsuSongs");
        fs::create_dir_all(&external_songs).unwrap();

        // Non-existent path inside data_root/webview2 must be rejected.
        assert!(!is_safe_saved_songs_root(
            &data_root.join("webview2").join("evil"),
            &data_root
        ));
        // Non-existent <data_root>/Songs and subdirectories are allowed.
        assert!(is_safe_saved_songs_root(
            &data_root.join("Songs"),
            &data_root
        ));
        assert!(is_safe_saved_songs_root(
            &data_root.join("Songs").join("custom"),
            &data_root
        ));
        // Parent of data_root is rejected.
        assert!(!is_safe_saved_songs_root(tmp.path(), &data_root));
        // External new folder is allowed.
        assert!(is_safe_saved_songs_root(
            &tmp.path().join("MySavedSongs"),
            &data_root
        ));
        assert!(checked_saved_songs_root(
            &data_root,
            &external_songs,
            &data_root.display().to_string()
        )
        .is_err());
        assert_eq!(
            checked_saved_songs_root(&data_root, &external_songs, "  ").unwrap(),
            external_songs
        );
        assert_eq!(
            checked_saved_songs_root(
                &data_root,
                &data_root.join("Songs"),
                &format!(" {} ", external_songs.display())
            )
            .unwrap(),
            external_songs
        );
        // Skins root rejects data_root and accepts external dir.
        assert!(!is_safe_skins_root(&data_root, &data_root));
        assert!(!is_safe_skins_root(&data_root.join("webview2"), &data_root));
        assert!(is_safe_skins_root(&external_songs, &data_root));
    }

    #[test]
    fn chooses_exe_dir_songs_as_default_with_safe_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        let data_root = tmp.path().join("AppData");
        let install_dir = tmp.path().join("HitsoundBox");
        fs::create_dir_all(data_root.join("webview2")).unwrap();
        fs::create_dir_all(&install_dir).unwrap();

        assert_eq!(
            choose_default_saved_songs_root(&data_root, Some(&install_dir), false),
            install_dir.join("Songs")
        );
        assert_eq!(
            choose_default_saved_songs_root(&data_root, Some(&install_dir), true),
            data_root.join("Songs")
        );
        assert_eq!(
            choose_default_saved_songs_root(&data_root, None, false),
            data_root.join("Songs")
        );
        assert_eq!(
            choose_default_saved_songs_root(&data_root, Some(&data_root.join("webview2")), false),
            data_root.join("Songs")
        );
        #[cfg(windows)]
        if let Ok(program_files) = std::env::var("PROGRAMFILES") {
            let pf_install = PathBuf::from(program_files).join("HitsoundBox");
            assert_eq!(
                choose_default_saved_songs_root(&data_root, Some(&pf_install), false),
                data_root.join("Songs")
            );
        }
    }

    #[test]
    fn client_folder_binding_cannot_overwrite_nested_settings_root() {
        let tmp = tempfile::tempdir().unwrap();
        let saved = tmp.path().join("Saved");
        let skins = saved.join("Skins");
        fs::create_dir_all(&skins).unwrap();
        let settings = ClientSettings {
            local_skins_folder: skins.display().to_string(),
            local_saved_songs_folder: saved.display().to_string(),
            ..Default::default()
        };
        let source = tmp.path().join("map.osu");
        fs::write(&source, "[General]\nAudioFilename: audio.mp3").unwrap();
        let (_, zip, _) = crate::files::pack_local_osu_as_osz(&source).unwrap();
        let result = save_beatmap_to_local_folder(
            &saved,
            Some(&settings.local_skins_folder),
            "Skins",
            &zip,
            None,
            |target| is_not_settings_root(target, &saved, &settings),
        );
        assert!(result.is_err());
        assert!(!skins.join("map.osu").exists());
    }

    #[test]
    fn source_target_requires_explicit_import_and_never_allows_roots_or_sensitive_paths() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let data = root.join("data");
        let saved = root.join("Saved");
        let songs = root.join("Songs");
        let skins = root.join("Skins");
        let configured = root.join("Custom Saved");
        let project = songs.join("Set");
        let settings = ClientSettings {
            local_songs_folder: songs.display().to_string(),
            local_skins_folder: skins.display().to_string(),
            local_saved_songs_folder: configured.display().to_string(),
            ..Default::default()
        };
        for path in [
            &data,
            &saved,
            &songs,
            &skins,
            &configured,
            &project,
            &data.join("webview2"),
        ] {
            fs::create_dir_all(path).unwrap();
        }
        let allowed =
            |path: &Path, approved| source_target_allowed(path, &data, &saved, &settings, approved);
        for path in [
            &data,
            &saved,
            &songs,
            &skins,
            &configured,
            &data.join("webview2"),
        ] {
            assert!(!allowed(path, true), "{}", path.display());
        }
        assert!(!allowed(&project, false));
        assert!(allowed(&project, true));
    }

    #[test]
    fn open_local_beatmap_validates_extension_and_configured_roots() {
        let tmp = tempfile::tempdir().unwrap();
        let data_root = tmp.path().join("data");
        let songs = tmp.path().join("Songs");
        let saved = tmp.path().join("SavedSongs");
        let outside = tmp.path().join("Other");
        fs::create_dir_all(&data_root).unwrap();
        fs::create_dir_all(songs.join("MapA")).unwrap();
        fs::create_dir_all(saved.join("MapB")).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let osu_in_songs = songs.join("MapA").join("a.osu");
        let osu_in_saved = saved.join("MapB").join("b.osu");
        let osu_outside = outside.join("c.osu");
        let dpapi_in_songs = songs.join("MapA").join("session.dpapi");
        fs::write(&osu_in_songs, b"osu").unwrap();
        fs::write(&osu_in_saved, b"osu").unwrap();
        fs::write(&osu_outside, b"osu").unwrap();
        fs::write(&dpapi_in_songs, b"secret").unwrap();

        let settings = ClientSettings {
            local_songs_folder: songs.display().to_string(),
            local_saved_songs_folder: saved.display().to_string(),
            ..ClientSettings::default()
        };

        assert!(validate_open_local_beatmap_path(
            &osu_in_songs,
            &data_root,
            &data_root.join("Songs"),
            &settings
        )
        .is_ok());
        assert!(validate_open_local_beatmap_path(
            &osu_in_saved,
            &data_root,
            &data_root.join("Songs"),
            &settings
        )
        .is_ok());
        assert!(validate_open_local_beatmap_path(
            &osu_outside,
            &data_root,
            &data_root.join("Songs"),
            &settings
        )
        .is_err());
        assert!(validate_open_local_beatmap_path(
            &dpapi_in_songs,
            &data_root,
            &data_root.join("Songs"),
            &settings
        )
        .is_err());
    }

    #[test]
    fn rejects_unc_paths_and_sensitive_windows_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let data_root = tmp.path().join("data");
        fs::create_dir_all(&data_root).unwrap();

        assert!(is_unc_or_device_path(Path::new(
            r"\\attacker.example\share\evil.osz"
        )));
        assert!(is_unc_or_device_path(Path::new("//attacker.example/share")));
        assert!(!is_unc_or_device_path(tmp.path()));

        assert!(!is_safe_songs_root(
            Path::new(r"\\attacker.example\share"),
            &data_root
        ));
        assert!(!is_safe_saved_songs_root(
            Path::new(r"\\attacker.example\share"),
            &data_root
        ));
        assert!(!is_safe_saved_songs_root(
            Path::new(r"\\?\UNC\attacker.example\share"),
            &data_root
        ));

        #[cfg(windows)]
        if let Ok(appdata) = std::env::var("APPDATA") {
            let startup = PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
                .join("Startup");
            assert!(!is_safe_saved_songs_root(&startup, &data_root));
        }
    }

    #[test]
    fn bounded_approval_set_evicts_oldest_instead_of_clearing_all() {
        let mut set = BoundedApprovalSet::new(3);
        set.insert("a".into());
        set.insert("b".into());
        set.insert("c".into());
        assert_eq!(set.len(), 3);
        set.insert("d".into());
        assert_eq!(set.len(), 3);
        assert!(!set.contains("a"));
        assert!(set.contains("b"));
        assert!(set.contains("c"));
        assert!(set.contains("d"));
        set.insert("c".into());
        assert_eq!(set.len(), 3);
        assert!(set.contains("b"));
    }

    #[test]
    fn pending_launch_approvals_preserve_first_file_past_256_and_bound_after_consume() {
        let mut set = BoundedApprovalSet::new(256);
        for i in 0..260 {
            set.insert_pending(format!("c:/maps/file_{i}.osu"));
        }
        assert_eq!(set.pending_len(), 260);
        assert_eq!(set.len(), 0);
        // Entry #0 MUST remain authorized even after 259 subsequent files were queued.
        assert!(set.contains("c:/maps/file_0.osu"));
        assert!(set.consume("c:/maps/file_0.osu"));
        for i in 1..260 {
            assert!(
                set.consume(&format!("c:/maps/file_{i}.osu")),
                "file_{i} should be authorized on consume"
            );
        }
        assert_eq!(set.pending_len(), 0);
        // Retained set is still capped at 256 after consumption.
        assert_eq!(set.len(), 256);
        assert!(!set.contains("c:/maps/file_0.osu"));
        assert!(set.contains("c:/maps/file_259.osu"));

        // Drained pending approvals from a reloaded WebView are purged on next document load,
        // while brand-new or concurrently enqueued pending items (including duplicate paths) survive.
        let mut reload_set = BoundedApprovalSet::new(256);
        let mut first_batch = Vec::new();
        for i in 0..300 {
            let key = format!("c:/maps/batch_{i}.osu");
            reload_set.insert_pending(key.clone());
            first_batch.push(key);
        }
        // Concurrent second-instance enqueue happens before mark_pending_drained_keys runs.
        reload_set.insert_pending("c:/maps/fresh.osu".into());
        reload_set.insert_pending("c:/maps/batch_1.osu".into());
        reload_set.mark_pending_drained_keys(first_batch);
        assert!(reload_set.consume("c:/maps/batch_0.osu"));
        // WebView reloads -> purge orphaned drained entries from first_batch only.
        reload_set.purge_drained_pending();
        assert_eq!(reload_set.pending_len(), 2);
        assert!(!reload_set.contains("c:/maps/batch_2.osu"));
        assert!(reload_set.contains("c:/maps/batch_0.osu"));
        assert!(reload_set.contains("c:/maps/batch_1.osu"));
        assert!(reload_set.contains("c:/maps/fresh.osu"));

        // Reverse consumption order: consuming 259..=1 must NOT evict unconsumed pending file_0.
        let mut rev = BoundedApprovalSet::new(256);
        for i in 0..260 {
            rev.insert_pending(format!("c:/maps/rev_{i}.osu"));
        }
        for i in (1..260).rev() {
            assert!(rev.consume(&format!("c:/maps/rev_{i}.osu")));
        }
        assert!(rev.contains("c:/maps/rev_0.osu"));
        assert!(rev.consume("c:/maps/rev_0.osu"));
        assert_eq!(rev.pending_len(), 0);
        assert_eq!(rev.len(), 256);
    }

    #[cfg(windows)]
    #[test]
    fn canonical_local_path_accepts_verbatim_disk_and_rejects_unc_or_device() {
        assert!(is_canonical_local_path(Path::new(r"\\?\C:\Songs")));
        assert!(is_canonical_local_path(Path::new(r"C:\Songs")));
        assert!(!is_canonical_local_path(Path::new(r"\\?\UNC\server\share")));
        assert!(!is_canonical_local_path(Path::new(r"\\server\share")));
        assert!(!is_canonical_local_path(Path::new(r"\\.\PhysicalDrive0")));
    }
}

#[tauri::command]
pub fn get_frontend_ota_status(
    state: State<'_, Arc<AppState>>,
) -> crate::frontend_ota::FrontendOtaStatus {
    state.frontend_ota.status()
}
#[tauri::command]
pub async fn check_frontend_ota(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::frontend_ota::FrontendOtaCheckResult, String> {
    #[cfg(debug_assertions)]
    if std::env::var("HSB_ENABLE_DEV_OTA").as_deref() != Ok("1") {
        return Ok(state.frontend_ota.disabled());
    }
    state.frontend_ota.check_and_stage().await
}
#[tauri::command]
pub fn apply_pending_frontend_ota(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::frontend_ota::FrontendOtaStatus, String> {
    state.frontend_ota.apply_pending()
}
#[tauri::command]
pub fn confirm_frontend_boot_ok(
    state: State<'_, Arc<AppState>>,
    boot_token: Option<String>,
    bundle_version: Option<String>,
) -> Result<crate::frontend_ota::FrontendOtaStatus, String> {
    state.startup_splash.notify_frontend_ready();
    state
        .frontend_ota
        .confirm_boot_ok(boot_token.as_deref(), bundle_version.as_deref())
}

#[tauri::command]
pub async fn midi_timbre_status_cmd(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<crate::midi_timbres::MidiTimbreStatus>, String> {
    let mgr = Arc::clone(&state.midi_timbres);
    tokio::task::spawn_blocking(move || mgr.list_statuses())
        .await
        .map_err(|e| format!("读取 MIDI 音色状态失败：{e}"))
}

#[tauri::command]
pub async fn midi_timbre_download_cmd(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    pack_id: String,
    files: Vec<crate::midi_timbres::MidiTimbreDownloadFile>,
) -> Result<crate::midi_timbres::MidiTimbreStatus, String> {
    state
        .midi_timbres
        .download_timbre(&app, id.trim(), pack_id.trim(), files)
        .await
}

#[tauri::command]
pub async fn midi_timbre_delete_cmd(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<crate::midi_timbres::MidiTimbreStatus, String> {
    let mgr = Arc::clone(&state.midi_timbres);
    tokio::task::spawn_blocking(move || mgr.delete_timbre(id.trim()))
        .await
        .map_err(|e| format!("删除 MIDI 音色失败：{e}"))?
}
