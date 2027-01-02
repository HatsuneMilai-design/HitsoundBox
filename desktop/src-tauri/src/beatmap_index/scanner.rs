use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use rayon::prelude::*;
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{
    GetCurrentThread, GetThreadPriority, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
};

use super::db::{self, DbDelta, DbLoadState, StoredRow};
use super::parser::{
    compute_md5, group_key, parse_beatmap_bytes, stable_cache_path, DifficultyRow,
    MAX_BEATMAP_BYTES,
};

const BATCH_SIZE: usize = 128;
const PREVIEW_INTERVAL: Duration = Duration::from_millis(750);

#[cfg(windows)]
struct ScanPriority(i32);

#[cfg(windows)]
impl ScanPriority {
    fn lower() -> Option<Self> {
        unsafe {
            let thread = GetCurrentThread();
            let previous = GetThreadPriority(thread);
            if previous == i32::MAX || previous <= THREAD_PRIORITY_BELOW_NORMAL {
                return None;
            }
            if SetThreadPriority(thread, THREAD_PRIORITY_BELOW_NORMAL) == 0 {
                return None;
            }
            Some(Self(previous))
        }
    }
}

#[cfg(windows)]
impl Drop for ScanPriority {
    fn drop(&mut self) {
        unsafe {
            SetThreadPriority(GetCurrentThread(), self.0);
        }
    }
}

static SCAN_POOL: LazyLock<Option<rayon::ThreadPool>> = LazyLock::new(|| {
    let available = std::thread::available_parallelism().map_or(1, usize::from);
    let builder = rayon::ThreadPoolBuilder::new().num_threads((available / 2).clamp(1, 4));
    #[cfg(windows)]
    let builder = builder.start_handler(|_| unsafe {
        SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    });
    builder.build().ok()
});

fn scan_map<T: Send, R: Send>(items: Vec<T>, process: impl Fn(T) -> R + Send + Sync) -> Vec<R> {
    if let Some(pool) = SCAN_POOL.as_ref() {
        pool.install(|| items.into_par_iter().map(process).collect())
    } else {
        items.into_iter().map(process).collect()
    }
}

#[derive(Clone, Debug)]
pub struct StableCacheRecord {
    pub md5: [u8; 16],
    pub mode: i32,
    pub stars: Option<f64>,
    pub status_code: u8,
    pub played: bool,
}

pub struct ScanOutput {
    pub rows: Vec<DifficultyRow>,
    pub skipped: usize,
    pub error: String,
    pub cancelled: bool,
    pub db_updated: bool,
    pub rows_changed: bool,
}

struct DiscoveredFile {
    relative_path: String,
    path: String,
    folder: String,
    size: i64,
    modified_ms: Option<i64>,
    added_ms: Option<i64>,
}

enum WorkItem {
    Skipped {
        old_id: Option<i64>,
    },
    Cached {
        stored: Box<StoredRow>,
        path: String,
        folder: String,
        added_ms: Option<i64>,
    },
    Dirty {
        old_id: Option<i64>,
        file: DiscoveredFile,
        need_md5: bool,
    },
}

enum ProcessedItem {
    Skipped {
        old_id: Option<i64>,
    },
    Cached {
        id: i64,
        row: DifficultyRow,
        meta_changed: bool,
    },
    Parsed {
        old_id: Option<i64>,
        row: DifficultyRow,
    },
}

#[cfg(windows)]
fn filetime_to_unix_ms(ticks: u64) -> Option<i64> {
    const WINDOWS_TO_UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
    if ticks == 0 {
        return None;
    }
    let signed = i64::try_from(ticks).ok()?;
    let delta = signed.checked_sub(WINDOWS_TO_UNIX_EPOCH_TICKS)?;
    Some(delta.div_euclid(10_000))
}

#[cfg(windows)]
fn extract_times(meta: &fs::Metadata) -> (Option<i64>, Option<i64>) {
    use std::os::windows::fs::MetadataExt;
    (
        filetime_to_unix_ms(meta.creation_time()),
        filetime_to_unix_ms(meta.last_write_time()),
    )
}

#[cfg(not(windows))]
fn extract_times(meta: &fs::Metadata) -> (Option<i64>, Option<i64>) {
    use std::time::UNIX_EPOCH;
    let to_ms = |res: std::io::Result<std::time::SystemTime>| -> Option<i64> {
        let t = res.ok()?;
        match t.duration_since(UNIX_EPOCH) {
            Ok(d) => i64::try_from(d.as_millis()).ok(),
            Err(e) => i64::try_from(e.duration().as_millis()).ok().map(|v| -v),
        }
    };
    (to_ms(meta.created()), to_ms(meta.modified()))
}

#[inline]
fn has_osu_extension(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() >= 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".osu")
}

fn is_windows_reparse_point(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        false
    }
}

const MAX_SCAN_DEPTH: usize = 32;

type DirectoryScan = (Vec<(String, Option<i64>, usize)>, Vec<DiscoveredFile>);

fn scan_single_dir(
    folder: &str,
    dir_added_ms: Option<i64>,
    depth: usize,
    root_prefix: &str,
    cancel_flag: &AtomicBool,
) -> Result<DirectoryScan, String> {
    let io_error = |e: std::io::Error| format!("无法完整扫描 {folder}：{e}；已保留原索引");
    let mut subdirs = Vec::new();
    let mut files = Vec::new();
    if cancel_flag.load(Ordering::Relaxed) {
        return Ok((subdirs, files));
    }
    let read_dir = fs::read_dir(folder).map_err(io_error)?;
    for entry_res in read_dir {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }
        let entry = entry_res.map_err(io_error)?;
        let file_type = entry.file_type().map_err(io_error)?;
        if file_type.is_symlink() {
            continue;
        }
        let file_name_os = entry.file_name();
        let Some(file_name) = file_name_os.to_str() else {
            continue;
        };
        if !file_type.is_dir() && !has_osu_extension(file_name) {
            continue;
        }
        let meta = entry.metadata().map_err(io_error)?;
        if is_windows_reparse_point(&meta) {
            continue;
        }
        let (birth_ms, mod_ms) = extract_times(&meta);
        let full_path = if folder.ends_with('/') {
            format!("{folder}{file_name}")
        } else {
            format!("{folder}/{file_name}")
        };
        if file_type.is_dir() {
            if file_name.starts_with(".hsb-save-") || depth >= MAX_SCAN_DEPTH {
                continue;
            }
            subdirs.push((full_path, birth_ms, depth + 1));
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let relative_path = full_path
            .strip_prefix(root_prefix)
            .unwrap_or(file_name)
            .to_owned();
        let added_ms = dir_added_ms.or(birth_ms);
        let size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
        files.push(DiscoveredFile {
            relative_path,
            path: full_path,
            folder: folder.to_owned(),
            size,
            modified_ms: mod_ms,
            added_ms,
        });
    }
    Ok((subdirs, files))
}

#[inline]
fn opt_f64_eq(a: Option<f64>, b: Option<f64>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => x.to_bits() == y.to_bits(),
        _ => false,
    }
}

fn read_bounded_file(path: &str) -> Option<Vec<u8>> {
    let file = File::open(path).ok()?;
    let mut bytes = Vec::new();
    if let Ok(meta) = file.metadata() {
        let len = meta.len();
        if len > MAX_BEATMAP_BYTES as u64 {
            return None;
        }
        bytes.reserve(len as usize);
    }
    let mut limited = file.take((MAX_BEATMAP_BYTES + 1) as u64);
    limited.read_to_end(&mut bytes).ok()?;
    if bytes.len() > MAX_BEATMAP_BYTES {
        return None;
    }
    Some(bytes)
}

fn apply_stable_cache(row: &mut DifficultyRow, stable_cache: &HashMap<String, StableCacheRecord>) {
    if stable_cache.is_empty() {
        row.stars = None;
        row.status_code = 0;
        row.played = None;
        return;
    }
    let key = stable_cache_path(&row.relative_path);
    if let Some(cached) = stable_cache.get(&key) {
        if cached.mode == row.mode && cached.md5 == row.md5 {
            row.stars = cached.stars;
            row.status_code = cached.status_code;
            row.played = Some(cached.played);
            return;
        }
    }
    row.stars = None;
    row.status_code = 0;
    row.played = None;
}

fn process_batch(
    batch: Vec<DiscoveredFile>,
    previous: &mut HashMap<String, StoredRow>,
    stable_cache: Option<&HashMap<String, StableCacheRecord>>,
    skip_cached_stable_reapply: bool,
    has_persistence: bool,
    cancel_flag: &AtomicBool,
) -> Vec<ProcessedItem> {
    let mut items = Vec::with_capacity(batch.len());
    let mut dirty_count = 0usize;
    let cache_has_entries = stable_cache.map(|m| !m.is_empty()).unwrap_or(false);

    for file in batch {
        if file.size > MAX_BEATMAP_BYTES as i64 {
            let old_id = previous.remove(&file.relative_path).map(|s| s.id);
            items.push(WorkItem::Skipped { old_id });
            continue;
        }

        if let Some(stored) = previous.remove(&file.relative_path) {
            if let Some(mod_ms) = file.modified_ms {
                if stored.row.size == file.size && stored.row.modified_ms == mod_ms {
                    items.push(WorkItem::Cached {
                        stored: Box::new(stored),
                        path: file.path,
                        folder: file.folder,
                        added_ms: file.added_ms,
                    });
                    continue;
                }
            }
            let need_md5 = has_persistence || cache_has_entries;
            dirty_count += 1;
            items.push(WorkItem::Dirty {
                old_id: Some(stored.id),
                file,
                need_md5,
            });
        } else {
            let need_md5 = has_persistence || cache_has_entries;
            dirty_count += 1;
            items.push(WorkItem::Dirty {
                old_id: None,
                file,
                need_md5,
            });
        }
    }

    let process_one = |item: WorkItem| -> ProcessedItem {
        match item {
            WorkItem::Skipped { old_id } => ProcessedItem::Skipped { old_id },
            WorkItem::Cached {
                mut stored,
                path,
                folder,
                added_ms,
            } => {
                let prev_added = stored.row.added_ms;
                let prev_stars = stored.row.stars;
                let prev_status = stored.row.status_code;
                let prev_played = stored.row.played;

                stored.row.path = path;
                stored.row.folder = folder;
                stored.row.set_key = group_key(&stored.row);
                stored.row.added_ms = added_ms;
                stored.row.has_modified = true;
                if !skip_cached_stable_reapply {
                    if let Some(cache) = stable_cache {
                        apply_stable_cache(&mut stored.row, cache);
                    }
                }

                let meta_changed = prev_added != stored.row.added_ms
                    || !opt_f64_eq(prev_stars, stored.row.stars)
                    || prev_status != stored.row.status_code
                    || prev_played != stored.row.played;

                ProcessedItem::Cached {
                    id: stored.id,
                    row: stored.row,
                    meta_changed,
                }
            }
            WorkItem::Dirty {
                old_id,
                file,
                need_md5,
            } => {
                if cancel_flag.load(Ordering::Relaxed) {
                    return ProcessedItem::Skipped { old_id };
                }
                let Some(bytes) = read_bounded_file(&file.path) else {
                    return ProcessedItem::Skipped { old_id };
                };
                let mut row = DifficultyRow::new(file.relative_path, file.path, file.folder);
                if !parse_beatmap_bytes(&mut row, &bytes, Some(cancel_flag)) {
                    return ProcessedItem::Skipped { old_id };
                }
                if need_md5 {
                    row.md5 = compute_md5(&bytes);
                }
                row.size = file.size;
                row.has_modified = file.modified_ms.is_some();
                row.modified_ms = file.modified_ms.unwrap_or(0);
                row.added_ms = file.added_ms;
                if let Some(cache) = stable_cache {
                    apply_stable_cache(&mut row, cache);
                }
                ProcessedItem::Parsed { old_id, row }
            }
        }
    };

    // Only engage the rayon thread pool when there are dirty files to read/parse/hash.
    // Warm batches stay zero-overhead on the coordinator thread.
    if dirty_count >= 2 {
        scan_map(items, process_one)
    } else {
        items.into_iter().map(process_one).collect()
    }
}

pub fn scan_local_beatmaps<FCancel, FProgress, FPreview>(
    root: &str,
    db_path: Option<&Path>,
    stable_cache: &HashMap<String, StableCacheRecord>,
    is_cancelled: FCancel,
    on_progress: Option<FProgress>,
    on_preview: Option<FPreview>,
) -> ScanOutput
where
    FCancel: FnMut() -> bool,
    FProgress: FnMut(usize),
    FPreview: FnMut(&[DifficultyRow]),
{
    let mut preloaded = Some(stable_cache.clone());
    scan_local_beatmaps_smart(
        root,
        db_path,
        None,
        move || preloaded.take().unwrap_or_default(),
        is_cancelled,
        None::<fn()>,
        on_progress,
        on_preview,
    )
}

/// Optimized local beatmap scanner:
/// - Skips reading/parsing `osu!.db` completely on warm scans when `osu_db_fp` matches the DB
///   and no `.osu` files changed on disk (lazily loading `osu!.db` only if a dirty file appears).
/// - Invokes `on_before_db_write` strictly right before mutating SQLite so read-only queries
///   stay available throughout unchanged warm scans on Windows.
/// - Emits preview batches only when the SQLite index is absent/rebuilding (cold scan).
#[allow(clippy::too_many_arguments)]
pub fn scan_local_beatmaps_smart<FCancel, FLoadCache, FBeforeWrite, FProgress, FPreview>(
    root: &str,
    db_path: Option<&Path>,
    osu_db_fp: Option<&str>,
    mut load_stable_cache: FLoadCache,
    mut is_cancelled: FCancel,
    mut on_before_db_write: Option<FBeforeWrite>,
    mut on_progress: Option<FProgress>,
    mut on_preview: Option<FPreview>,
) -> ScanOutput
where
    FCancel: FnMut() -> bool,
    FLoadCache: FnMut() -> HashMap<String, StableCacheRecord>,
    FBeforeWrite: FnMut(),
    FProgress: FnMut(usize),
    FPreview: FnMut(&[DifficultyRow]),
{
    #[cfg(windows)]
    let _priority = ScanPriority::lower();
    let mut output = ScanOutput {
        rows: Vec::new(),
        skipped: 0,
        error: String::new(),
        cancelled: false,
        db_updated: false,
        rows_changed: false,
    };

    if is_cancelled() {
        output.cancelled = true;
        return output;
    }

    let has_persistence = db_path.is_some();
    let loaded = match db_path {
        Some(path) => db::load_cached_rows(path, root, &mut is_cancelled),
        None => db::LoadedCache {
            state: DbLoadState::Missing,
            rows: HashMap::new(),
            osu_db_fp: None,
        },
    };
    if is_cancelled() {
        output.cancelled = true;
        return output;
    }

    let db_state = loaded.state;
    let osu_db_unchanged = db_state == DbLoadState::Valid
        && osu_db_fp.is_some()
        && loaded.osu_db_fp.as_deref() == osu_db_fp;
    let osu_db_fp_changed = osu_db_fp.is_some() && loaded.osu_db_fp.as_deref() != osu_db_fp;

    // Load osu!.db eagerly only when DB is cold or osu!.db changed; on unchanged warm scans,
    // keep it unloaded unless a dirty/new `.osu` file is actually discovered.
    let mut stable_cache_opt: Option<HashMap<String, StableCacheRecord>> = if osu_db_unchanged {
        None
    } else {
        let map = load_stable_cache();
        if is_cancelled() {
            output.cancelled = true;
            return output;
        }
        Some(map)
    };

    let mut previous = loaded.rows;
    if !previous.is_empty() {
        output.rows.reserve(previous.len());
    }

    let mut root_clean = root.trim_end_matches('/').to_owned();
    if root_clean.is_empty() || root_clean.ends_with(':') {
        root_clean.push('/');
    }
    let root_prefix = if root_clean.ends_with('/') {
        root_clean.clone()
    } else {
        format!("{root_clean}/")
    };

    let mut directories: Vec<(String, Option<i64>, usize)> = vec![(root_clean.clone(), None, 0)];
    let mut pending_batch: Vec<DiscoveredFile> = Vec::with_capacity(BATCH_SIZE);
    let mut enumerated: usize = 0;
    let mut published: usize = 0;
    let mut preview_timer = Instant::now();
    let allow_preview = db_state != DbLoadState::Valid;

    let mut inserted_indices: Vec<usize> = Vec::new();
    let mut updated_indices: Vec<(i64, usize)> = Vec::new();
    let mut meta_updated_indices: Vec<(i64, usize)> = Vec::new();
    let mut deleted_ids: Vec<i64> = Vec::new();
    let cancel_flag = AtomicBool::new(false);
    let mut check_cancelled = || -> bool {
        if cancel_flag.load(Ordering::Relaxed) {
            return true;
        }
        if is_cancelled() {
            cancel_flag.store(true, Ordering::Relaxed);
            return true;
        }
        false
    };

    let batch_has_dirty = |batch: &[DiscoveredFile], prev: &HashMap<String, StoredRow>| -> bool {
        for f in batch {
            if f.size > MAX_BEATMAP_BYTES as i64 {
                continue;
            }
            match prev.get(&f.relative_path) {
                Some(stored) => {
                    if f.modified_ms != Some(stored.row.modified_ms) || stored.row.size != f.size {
                        return true;
                    }
                }
                None => return true,
            }
        }
        false
    };

    let mut flush_batch = |batch: Vec<DiscoveredFile>,
                           enumerated: &mut usize,
                           published: &mut usize,
                           preview_timer: &mut Instant,
                           previous: &mut HashMap<String, StoredRow>,
                           stable_cache_opt: &mut Option<HashMap<String, StableCacheRecord>>,
                           output: &mut ScanOutput,
                           inserted_indices: &mut Vec<usize>,
                           updated_indices: &mut Vec<(i64, usize)>,
                           meta_updated_indices: &mut Vec<(i64, usize)>,
                           deleted_ids: &mut Vec<i64>,
                           on_progress: &mut Option<FProgress>,
                           on_preview: &mut Option<FPreview>| {
        if batch.is_empty() {
            return;
        }
        // Lazily load osu!.db only if an unchanged warm scan actually encounters a new/modified file.
        if stable_cache_opt.is_none()
            && osu_db_fp != Some("none")
            && batch_has_dirty(&batch, previous)
        {
            *stable_cache_opt = Some(load_stable_cache());
        }
        let batch_len = batch.len();
        let processed = process_batch(
            batch,
            previous,
            stable_cache_opt.as_ref(),
            osu_db_unchanged,
            has_persistence,
            &cancel_flag,
        );

        for item in processed {
            match item {
                ProcessedItem::Skipped { old_id } => {
                    output.skipped += 1;
                    if let Some(id) = old_id {
                        deleted_ids.push(id);
                    }
                }
                ProcessedItem::Cached {
                    id,
                    row,
                    meta_changed,
                } => {
                    let idx = output.rows.len();
                    output.rows.push(row);
                    if meta_changed {
                        meta_updated_indices.push((id, idx));
                    }
                }
                ProcessedItem::Parsed { old_id, row } => {
                    let idx = output.rows.len();
                    output.rows.push(row);
                    if let Some(id) = old_id {
                        updated_indices.push((id, idx));
                    } else {
                        inserted_indices.push(idx);
                    }
                }
            }
        }

        let prev_enum = *enumerated;
        *enumerated += batch_len;
        // Fire progress whenever we crossed a 128-file boundary (exact parity with C++).
        if (*enumerated / BATCH_SIZE) > (prev_enum / BATCH_SIZE) {
            if let Some(cb) = on_progress.as_mut() {
                cb((*enumerated / BATCH_SIZE) * BATCH_SIZE);
            }
        }

        if allow_preview {
            if let Some(cb) = on_preview.as_mut() {
                if output.rows.len().saturating_sub(*published) >= BATCH_SIZE
                    && (*published == 0 || preview_timer.elapsed() >= PREVIEW_INTERVAL)
                {
                    cb(&output.rows[*published..]);
                    *published = output.rows.len();
                    *preview_timer = Instant::now();
                }
            }
        }
    };

    const PARALLEL_DIR_THRESHOLD: usize = 16;
    const PARALLEL_DIR_CHUNK: usize = 64;

    while !directories.is_empty() {
        if directories.len() >= PARALLEL_DIR_THRESHOLD {
            if check_cancelled() {
                output.cancelled = true;
                output.rows.clear();
                return output;
            }
            let take_n = directories.len().min(PARALLEL_DIR_CHUNK);
            let start = directories.len() - take_n;
            let chunk: Vec<(String, Option<i64>, usize)> = directories.drain(start..).collect();
            let scanned = scan_map(chunk, |(folder, dir_added_ms, depth)| {
                scan_single_dir(&folder, dir_added_ms, depth, &root_prefix, &cancel_flag)
            });

            for result in scanned {
                let (child_dirs, files) = match result {
                    Ok(v) => v,
                    Err(e) => {
                        output.error = e;
                        return output;
                    }
                };
                directories.extend(child_dirs);
                for file in files {
                    pending_batch.push(file);
                    if pending_batch.len() >= BATCH_SIZE {
                        let batch =
                            std::mem::replace(&mut pending_batch, Vec::with_capacity(BATCH_SIZE));
                        flush_batch(
                            batch,
                            &mut enumerated,
                            &mut published,
                            &mut preview_timer,
                            &mut previous,
                            &mut stable_cache_opt,
                            &mut output,
                            &mut inserted_indices,
                            &mut updated_indices,
                            &mut meta_updated_indices,
                            &mut deleted_ids,
                            &mut on_progress,
                            &mut on_preview,
                        );
                        if check_cancelled() {
                            output.cancelled = true;
                            output.rows.clear();
                            return output;
                        }
                    }
                }
            }
            continue;
        }

        let Some((folder, dir_added_ms, depth)) = directories.pop() else {
            break;
        };
        let on_error = |e: std::io::Error| format!("无法完整扫描 {folder}：{e}；已保留原索引");
        let read_dir = match fs::read_dir(&folder) {
            Ok(v) => v,
            Err(e) => {
                output.error = on_error(e);
                return output;
            }
        };
        for entry_res in read_dir {
            if check_cancelled() {
                output.cancelled = true;
                output.rows.clear();
                return output;
            }
            let entry = match entry_res {
                Ok(v) => v,
                Err(e) => {
                    output.error = on_error(e);
                    return output;
                }
            };
            let file_type = match entry.file_type() {
                Ok(v) => v,
                Err(e) => {
                    output.error = on_error(e);
                    return output;
                }
            };
            if file_type.is_symlink() {
                continue;
            }
            let file_name_os = entry.file_name();
            let Some(file_name) = file_name_os.to_str() else {
                continue;
            };
            if !file_type.is_dir() && !has_osu_extension(file_name) {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(v) => v,
                Err(e) => {
                    output.error = on_error(e);
                    return output;
                }
            };
            if is_windows_reparse_point(&meta) {
                continue;
            }
            let (birth_ms, mod_ms) = extract_times(&meta);
            let full_path = if folder.ends_with('/') {
                format!("{folder}{file_name}")
            } else {
                format!("{folder}/{file_name}")
            };

            if file_type.is_dir() {
                if file_name.starts_with(".hsb-save-") || depth >= MAX_SCAN_DEPTH {
                    continue;
                }
                directories.push((full_path, birth_ms, depth + 1));
                continue;
            }
            if !file_type.is_file() {
                continue;
            }

            let relative_path = full_path
                .strip_prefix(&root_prefix)
                .unwrap_or(file_name)
                .to_owned();

            let added_ms = dir_added_ms.or(birth_ms);
            pending_batch.push(DiscoveredFile {
                relative_path,
                path: full_path,
                folder: folder.clone(),
                size: i64::try_from(meta.len()).unwrap_or(i64::MAX),
                modified_ms: mod_ms,
                added_ms,
            });

            if pending_batch.len() >= BATCH_SIZE {
                let batch = std::mem::replace(&mut pending_batch, Vec::with_capacity(BATCH_SIZE));
                flush_batch(
                    batch,
                    &mut enumerated,
                    &mut published,
                    &mut preview_timer,
                    &mut previous,
                    &mut stable_cache_opt,
                    &mut output,
                    &mut inserted_indices,
                    &mut updated_indices,
                    &mut meta_updated_indices,
                    &mut deleted_ids,
                    &mut on_progress,
                    &mut on_preview,
                );
                if check_cancelled() {
                    output.cancelled = true;
                    output.rows.clear();
                    return output;
                }
            }
        }
    }

    if !pending_batch.is_empty() {
        flush_batch(
            pending_batch,
            &mut enumerated,
            &mut published,
            &mut preview_timer,
            &mut previous,
            &mut stable_cache_opt,
            &mut output,
            &mut inserted_indices,
            &mut updated_indices,
            &mut meta_updated_indices,
            &mut deleted_ids,
            &mut on_progress,
            &mut on_preview,
        );
    }

    if check_cancelled() {
        output.cancelled = true;
        output.rows.clear();
        return output;
    }

    if let Some(cb) = on_progress.as_mut() {
        cb(enumerated);
    }

    // Any rows still remaining in `previous` were removed from disk.
    for (_, stored) in previous {
        deleted_ids.push(stored.id);
    }

    let delta = DbDelta {
        inserted: inserted_indices.iter().map(|&i| &output.rows[i]).collect(),
        updated: updated_indices
            .iter()
            .map(|&(id, i)| (id, &output.rows[i]))
            .collect(),
        meta_updated: meta_updated_indices
            .iter()
            .map(|&(id, i)| (id, &output.rows[i]))
            .collect(),
        deleted_ids,
    };
    output.rows_changed = db_state != DbLoadState::Valid || !delta.is_empty();

    if let Some(path) = db_path {
        let needs_db_write =
            db_state != DbLoadState::Valid || !delta.is_empty() || osu_db_fp_changed;
        if needs_db_write {
            if let Some(cb) = on_before_db_write.as_mut() {
                cb();
            }
            if let Ok(updated) = db::sync_database_with_meta(
                path,
                root,
                db_state,
                &output.rows,
                &delta,
                osu_db_fp,
                osu_db_fp_changed,
                &mut check_cancelled,
            ) {
                output.db_updated = updated;
            }
        }
    }

    output
}

#[cfg(test)]
mod tests {
    use super::super::query::execute_query;
    use super::*;

    fn make_osu(title: &str, version: &str) -> String {
        format!(
            "osu file format v14\n[General]\nAudioFilename: audio.mp3\nMode: 0\n\
             [Metadata]\nTitle: {title}\nArtist: Sound Team\nCreator: Mapper\nVersion: {version}\n\
             [Difficulty]\nCircleSize: 4\nOverallDifficulty: 8\nApproachRate: 9\n\
             [TimingPoints]\n0,500,4,1,0,90,1,0\n\
             [HitObjects]\n256,192,1000,1,0,0:0:0:0:\n256,192,11000,1,0,0:0:0:0:\n"
        )
    }

    #[test]
    fn unavailable_root_does_not_delete_previously_indexed_rows() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        std::fs::create_dir(&songs).unwrap();
        std::fs::write(songs.join("one.osu"), make_osu("One", "Normal")).unwrap();
        let root = songs.to_string_lossy().replace('\\', "/");
        let db_path = tmp.path().join("index.db");
        let scan = || {
            scan_local_beatmaps(
                &root,
                Some(&db_path),
                &HashMap::new(),
                || false,
                None::<fn(usize)>,
                None::<fn(&[DifficultyRow])>,
            )
        };
        assert_eq!(scan().rows.len(), 1);
        std::fs::rename(&songs, tmp.path().join("offline")).unwrap();
        let failed = scan();
        assert!(!failed.error.is_empty());
        assert!(!failed.db_updated);
        let saved = db::load_cached_rows(&db_path, &root, || false);
        assert_eq!(saved.rows.len(), 1);
    }

    #[test]
    fn incremental_sync_warm_zero_write_and_fts_consistency() {
        let base = std::env::temp_dir().join(format!("hsb_scan_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let songs = base.join("Songs");
        let set_dir = songs.join("SetA");
        fs::create_dir_all(&set_dir).unwrap();
        let db_path = base.join("local-beatmaps.idx");

        let f1 = set_dir.join("one.osu");
        let f2 = set_dir.join("two.osu");
        fs::write(&f1, make_osu("Alpha Horizon", "Normal")).unwrap();
        fs::write(&f2, make_osu("Beta Echo", "Insane")).unwrap();

        let root_str = songs.to_string_lossy().replace('\\', "/");
        let empty_cache = HashMap::new();

        // 1. Cold scan creates SQLite + FTS5 DB.
        let r1 = scan_local_beatmaps(
            &root_str,
            Some(&db_path),
            &empty_cache,
            || false,
            None::<fn(usize)>,
            None::<fn(&[DifficultyRow])>,
        );
        assert!(!r1.cancelled);
        assert!(r1.db_updated);
        assert_eq!(r1.rows.len(), 2);
        assert!(r1
            .rows
            .iter()
            .all(|row| row.has_modified && row.modified_ms != 0));
        let saved_bytes = fs::read(&db_path).unwrap();
        assert!(saved_bytes.starts_with(b"SQLite format 3\0"));

        // 2. Warm scan with no changes performs zero disk writes.
        let r2 = scan_local_beatmaps(
            &root_str,
            Some(&db_path),
            &empty_cache,
            || false,
            None::<fn(usize)>,
            None::<fn(&[DifficultyRow])>,
        );
        assert!(!r2.db_updated);
        assert_eq!(r2.rows.len(), 2);
        assert!(r2
            .rows
            .iter()
            .all(|row| row.has_modified && row.modified_ms != 0));
        assert_eq!(fs::read(&db_path).unwrap(), saved_bytes);

        // 3. Incremental edit + delete + insert updates SQLite & FTS5 in place.
        fs::write(&f1, make_osu("Gamma Nebula", "Normal")).unwrap();
        fs::remove_file(&f2).unwrap();
        let f3 = set_dir.join("three.osu");
        fs::write(&f3, make_osu("Delta Pulse", "Extra")).unwrap();

        let r3 = scan_local_beatmaps(
            &root_str,
            Some(&db_path),
            &empty_cache,
            || false,
            None::<fn(usize)>,
            None::<fn(&[DifficultyRow])>,
        );
        assert!(r3.db_updated);
        assert_eq!(r3.rows.len(), 2);

        let conn = db::open_readonly_validated(&db_path, &root_str).unwrap();
        // Old titles must be gone from FTS5!
        assert_eq!(execute_query(&conn, "Alpha", -1, 0).unwrap().paths.len(), 0);
        assert_eq!(execute_query(&conn, "Beta", -1, 0).unwrap().paths.len(), 0);
        // New/updated titles must match via FTS5!
        let q_gamma = execute_query(&conn, "Nebula", -1, 0).unwrap();
        assert!(q_gamma.used_fts);
        assert_eq!(q_gamma.paths.len(), 1);
        let q_delta = execute_query(&conn, "Pulse", -1, 0).unwrap();
        assert!(q_delta.used_fts);
        assert_eq!(q_delta.paths.len(), 1);
        drop(conn);

        // 4. Corrupt legacy file auto-rebuilds cleanly.
        fs::write(&db_path, b"HSBL_legacy_or_corrupt_bytes").unwrap();
        let r4 = scan_local_beatmaps(
            &root_str,
            Some(&db_path),
            &empty_cache,
            || false,
            None::<fn(usize)>,
            None::<fn(&[DifficultyRow])>,
        );
        assert!(r4.db_updated);
        assert_eq!(r4.rows.len(), 2);
        assert!(fs::read(&db_path)
            .unwrap()
            .starts_with(b"SQLite format 3\0"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn smart_scan_skips_osu_db_when_fingerprint_and_files_unchanged() {
        let base = std::env::temp_dir().join(format!("hsb_smart_scan_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let songs = base.join("Songs");
        let set_dir = songs.join("SetA");
        fs::create_dir_all(&set_dir).unwrap();
        let db_path = base.join("beatmap_index.db");
        let f1 = set_dir.join("one.osu");
        fs::write(&f1, make_osu("Alpha Horizon", "Normal")).unwrap();

        let root_str = songs.to_string_lossy().replace('\\', "/");
        let fp = "1024:1700000000000";

        // 1. Cold scan loads osu!.db once and persists osu_db_fp.
        let mut cache_loads = 0usize;
        let r1 = scan_local_beatmaps_smart(
            &root_str,
            Some(&db_path),
            Some(fp),
            || {
                cache_loads += 1;
                HashMap::new()
            },
            || false,
            None::<fn()>,
            None::<fn(usize)>,
            None::<fn(&[DifficultyRow])>,
        );
        assert_eq!(cache_loads, 1);
        assert!(r1.db_updated);
        assert!(r1.rows_changed);

        #[cfg(windows)]
        assert!(db::open_readonly_validated(
            &db_path,
            &root_str.to_ascii_uppercase().replace('/', "\\")
        )
        .is_ok());

        // 2. Warm scan with identical fingerprint and untouched files skips osu!.db & DB write completely.
        let mut before_write_calls = 0usize;
        let r2 = scan_local_beatmaps_smart(
            &root_str,
            Some(&db_path),
            Some(fp),
            || {
                cache_loads += 1;
                HashMap::new()
            },
            || false,
            Some(|| before_write_calls += 1),
            None::<fn(usize)>,
            None::<fn(&[DifficultyRow])>,
        );
        assert_eq!(cache_loads, 1, "warm scan must not re-parse osu!.db");
        assert_eq!(before_write_calls, 0, "warm scan must not write SQLite");
        assert!(!r2.db_updated);
        assert!(!r2.rows_changed);

        // 3. Direct display row load works immediately without scanning Songs/.
        let (_conn, display_rows) = db::load_display_rows(&db_path, &root_str).unwrap();
        assert_eq!(display_rows.len(), 1);
        assert_eq!(display_rows[0].title, "Alpha Horizon");
        assert!(!display_rows[0].path.is_empty());
        assert!(!display_rows[0].set_key.is_empty());

        let _ = fs::remove_dir_all(&base);
    }
}
