use crate::files::OsuDigests;
use std::fs;
use std::io::{self, BufRead, BufReader, Cursor, Read};
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};
use zip::ZipArchive;

const MAX_ARCHIVE_BYTES: usize = 256 * 1024 * 1024;
const MAX_ENTRY_COUNT: usize = 4096;
const MAX_TOTAL_UNCOMPRESSED_BYTES: u64 = 256 * 1024 * 1024;
const MAX_FOLDER_NAME_CHARS: usize = 120;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSaveResult {
    pub folder_name: String,
    pub folder_path: String,
    pub root_path: String,
    pub written_files: usize,
    pub written_osu_names: Vec<String>,
    #[serde(skip)]
    pub written_osu_digests: OsuDigests,
}

pub fn resolve_saved_songs_root(default_saved_root: &Path, configured: &str) -> PathBuf {
    let trimmed = configured.trim();
    if trimmed.is_empty() {
        default_saved_root.to_path_buf()
    } else {
        PathBuf::from(trimmed)
    }
}

fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn sanitize_folder_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_FOLDER_NAME_CHARS));
    for ch in raw.chars() {
        let illegal = matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            || (ch as u32) < 0x20
            || (ch as u32) == 0x7f;
        out.push(if illegal { '_' } else { ch });
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut trimmed: String = collapsed.chars().take(MAX_FOLDER_NAME_CHARS).collect();
    while trimmed.ends_with('.') || trimmed.ends_with(' ') {
        trimmed.pop();
    }
    while trimmed.starts_with(' ') {
        trimmed.remove(0);
    }
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "beatmap".to_string();
    }
    if is_windows_reserved_name(&trimmed) {
        return format!("_{trimmed}");
    }
    trimmed
}

fn is_valid_existing_folder_name(name: &str) -> bool {
    let trimmed = name.trim();
    // Existing NTFS components may start with ASCII spaces. Keep the exact
    // spelling for both the target and its journal, and validate the remainder.
    if trimmed.is_empty() || trimmed != name.trim_start_matches(' ') {
        return false;
    }
    if trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.ends_with('.')
        || trimmed.ends_with(' ')
    {
        return false;
    }
    if trimmed.chars().any(|c| {
        matches!(c, '<' | '>' | '"' | '|' | '?' | '*') || (c as u32) < 0x20 || (c as u32) == 0x7f
    }) {
        return false;
    }
    !is_windows_reserved_name(trimmed)
}

fn extract_beatmap_set_id_from_osu_file(path: &Path) -> Option<i64> {
    extract_beatmap_set_id(fs::File::open(path).ok()?)
}

const METADATA_SCAN_LIMIT: usize = 64 * 1024;

fn extract_beatmap_set_id(source: impl Read) -> Option<i64> {
    let mut reader = BufReader::new(source.take(METADATA_SCAN_LIMIT as u64));
    let mut bytes_read = 0usize;
    let mut in_metadata = false;
    let mut line = String::new();
    let mut first_line = true;

    while bytes_read < METADATA_SCAN_LIMIT {
        line.clear();
        let n = reader.read_line(&mut line).ok()?;
        if n == 0 {
            break;
        }
        bytes_read += n;
        // Do not interpret a prefix of an ID as an authorization to overwrite a folder.
        if bytes_read == METADATA_SCAN_LIMIT && !line.ends_with('\n') {
            break;
        }
        let trimmed = if first_line {
            first_line = false;
            line.trim_start_matches('\u{feff}').trim()
        } else {
            line.trim()
        };
        if trimmed.is_empty() || trimmed.starts_with("//") {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            if matches!(
                trimmed,
                "[Events]" | "[TimingPoints]" | "[Colours]" | "[HitObjects]"
            ) {
                break;
            }
            in_metadata = trimmed == "[Metadata]";
            continue;
        }
        if in_metadata {
            if let Some((key, val)) = trimmed.split_once(':') {
                if key.trim() == "BeatmapSetID" {
                    if let Ok(id) = val.trim().parse::<i64>() {
                        if id > 0 && id <= i32::MAX as i64 {
                            return Some(id);
                        }
                    }
                }
            }
        }
    }
    None
}

fn extract_beatmap_set_id_from_dir(dir: &Path) -> Option<i64> {
    let entries = fs::read_dir(dir).ok()?;
    let mut osu_paths: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            !is_symlink_or_reparse(p)
                && p.is_file()
                && p.extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("osu"))
        })
        .collect();
    osu_paths.sort();
    for osu in osu_paths {
        if let Some(id) = extract_beatmap_set_id_from_osu_file(&osu) {
            return Some(id);
        }
    }
    None
}

fn find_existing_folder_by_set_id(
    songs_root: &Path,
    base: &str,
    set_id: i64,
) -> Option<(String, PathBuf)> {
    let first = songs_root.join(base);
    if !is_symlink_or_reparse(&first)
        && first.is_dir()
        && extract_beatmap_set_id_from_dir(&first) == Some(set_id)
    {
        return Some((base.to_string(), first));
    }

    let entries = fs::read_dir(songs_root).ok()?;
    let id_str = set_id.to_string();
    let mut pass1: Vec<(String, PathBuf)> = Vec::new();
    let mut pass2: Vec<(String, PathBuf)> = Vec::new();

    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if is_symlink_or_reparse(&path) || !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".hsb-save-") || name == base || !is_valid_existing_folder_name(&name) {
            continue;
        }
        let is_prefix = name == id_str
            || name
                .strip_prefix(&id_str)
                .is_some_and(|rest| rest.starts_with([' ', '_', '-']));
        if is_prefix {
            pass1.push((name, path));
        } else {
            pass2.push((name, path));
        }
    }

    let sort_candidates = |list: &mut Vec<(String, PathBuf)>| {
        list.sort_by(|(a, _), (b, _)| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
    };
    sort_candidates(&mut pass1);
    for (name, path) in pass1 {
        if extract_beatmap_set_id_from_dir(&path) == Some(set_id) {
            return Some((name, path));
        }
    }

    sort_candidates(&mut pass2);
    for (name, path) in pass2 {
        if extract_beatmap_set_id_from_dir(&path) == Some(set_id) {
            return Some((name, path));
        }
    }

    None
}

fn normalize_dir_key(path: &Path) -> String {
    let mut s = path.to_string_lossy().replace('\\', "/");
    if let Some(stripped) = s.strip_prefix("//?/") {
        s = stripped.to_string();
    }
    while s.len() > 1 && s.ends_with('/') {
        #[cfg(windows)]
        if s.len() == 3 && s.as_bytes()[1] == b':' {
            break;
        }
        s.pop();
    }
    #[cfg(windows)]
    {
        s.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        s
    }
}

fn paths_match_dir(a: &Path, b: &Path) -> bool {
    if let (Ok(ca), Ok(cb)) = (fs::canonicalize(a), fs::canonicalize(b)) {
        return normalize_dir_key(&ca) == normalize_dir_key(&cb);
    }
    normalize_dir_key(a) == normalize_dir_key(b)
}

pub fn resolve_target_folder(
    songs_root: &Path,
    existing_folder_name: Option<&str>,
    suggested_folder_name: &str,
    incoming_set_id: Option<i64>,
) -> Result<(String, PathBuf), String> {
    fs::create_dir_all(songs_root).map_err(|e| format!("无法创建本地 Songs 保存目录：{e}"))?;

    // An older project may contain only a basename. It is a naming hint, never
    // authority to overwrite an unidentified map in the currently selected root.
    let bound = existing_folder_name.map(Path::new);
    let known_name = bound
        .and_then(Path::file_name)
        .and_then(|n| n.to_str())
        .filter(|name| is_valid_existing_folder_name(name));
    let base = known_name
        .map(str::to_owned)
        .unwrap_or_else(|| sanitize_folder_name(suggested_folder_name));
    if let (Some(path), Some(name)) = (bound, known_name) {
        if path.is_absolute()
            && path
                .parent()
                .is_some_and(|parent| paths_match_dir(parent, songs_root))
        {
            let target = songs_root.join(name);
            if !is_symlink_or_reparse(&target) && target.is_dir() {
                let target_id = extract_beatmap_set_id_from_dir(&target);
                if target_id.is_none() || target_id == incoming_set_id {
                    return Ok((name.to_owned(), target));
                }
            }
        }
    }
    let first = songs_root.join(&base);
    if let Some(sid) = incoming_set_id.filter(|&id| id > 0) {
        if let Some(found) = find_existing_folder_by_set_id(songs_root, &base, sid) {
            return Ok(found);
        }
    }

    if !first.exists() {
        return Ok((base, first));
    }

    if is_symlink_or_reparse(&first) {
        return Err(format!("拒绝写入符号链接目录：{}", first.display()));
    }

    for n in 2..=9999 {
        let candidate = format!("{base} ({n})");
        let path = songs_root.join(&candidate);
        if !path.exists() {
            return Ok((candidate, path));
        }
    }

    Err("本地 Songs 目录中同名文件夹过多，请清理后重试".to_string())
}

fn is_allowed_saved_beatmap_path(rel: &Path) -> bool {
    let Some(ext) = rel.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "osu"
            | "osb"
            | "wav"
            | "ogg"
            | "mp3"
            | "flac"
            | "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "bmp"
            | "gif"
            | "mp4"
            | "avi"
            | "flv"
            | "wmv"
            | "mkv"
            | "m4v"
            | "webm"
            | "txt"
    )
}

fn safe_relative_entry_path(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.contains('\\') || raw.contains(':') || raw.contains('\0') {
        return Err(format!("非法文件路径：{raw}"));
    }
    let mut rel = PathBuf::new();
    for comp in Path::new(raw).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty()
                    || s == "."
                    || s == ".."
                    || s.ends_with('.')
                    || s.ends_with(' ')
                    || is_windows_reserved_name(&s)
                {
                    return Err(format!("非法路径段：{raw}"));
                }
                rel.push(seg);
            }
            _ => return Err(format!("不允许跳出目标目录的路径：{raw}")),
        }
    }
    if rel.as_os_str().is_empty() {
        return Err("空文件路径".to_string());
    }
    Ok(rel)
}

fn is_symlink_or_reparse(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

pub(crate) fn ensure_no_symlink_components(root: &Path, rel: &Path) -> Result<(), String> {
    if is_symlink_or_reparse(root) {
        return Err(format!("拒绝写入符号链接目录：{}", root.display()));
    }
    let mut current = root.to_path_buf();
    for comp in rel.components() {
        current.push(comp);
        if is_symlink_or_reparse(&current) {
            return Err(format!("拒绝写入符号链接路径：{}", current.display()));
        }
    }
    Ok(())
}

// Multiple client processes can share an export root. Lock only the commit, after staging.
fn lock_save_root(root: &Path) -> io::Result<fs::File> {
    let canonical = fs::canonicalize(root)?;
    let identity = canonical.to_string_lossy();
    #[cfg(windows)]
    let identity = identity.to_lowercase();
    let digest = Sha256::digest(identity.as_bytes());
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(std::env::temp_dir().join(format!("hitsoundbox-save-{digest:x}.lock")))?;
    lock.lock()?;
    Ok(lock)
}

fn path_to_journal_string(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(seg) => Some(seg.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn safe_journal_relative_path(raw: &str) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let normalized = raw.replace('\\', "/");
        safe_relative_entry_path(&normalized)
    }
    #[cfg(not(windows))]
    {
        safe_relative_entry_path(raw)
    }
}

const SAVE_JOURNAL: &str = "pending.json";

#[derive(serde::Deserialize, Serialize)]
struct SaveJournal {
    folder: String,
    files: Vec<SaveFile>,
    new_dirs: Vec<String>,
}

#[derive(serde::Deserialize, Serialize)]
struct SaveFile {
    relative: String,
    had_original: bool,
    digest: [u8; 32],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    original_digest: Option<[u8; 32]>,
}

fn digest_file(path: &Path) -> io::Result<[u8; 32]> {
    let mut file = fs::File::open(path)?;
    let mut digest = Sha256::new();
    io::copy(&mut file, &mut digest)?;
    Ok(digest.finalize().into())
}

fn move_save_file(source: &Path, destination: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
        let source: Vec<_> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let destination: Vec<_> = destination
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        if unsafe {
            MoveFileExW(
                source.as_ptr(),
                destination.as_ptr(),
                MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    fs::rename(source, destination)
}

fn pending_save(
    target: &Path,
    staged: &Path,
    folder: &str,
    entries: &[(usize, PathBuf)],
) -> io::Result<SaveJournal> {
    let mut files = Vec::with_capacity(entries.len());
    let mut new_dirs = std::collections::BTreeSet::new();
    for (_, relative) in entries {
        ensure_no_symlink_components(target, relative).map_err(io::Error::other)?;
        let destination = target.join(relative);
        let had_original = destination.try_exists()?;
        if had_original && !destination.is_file() {
            return Err(io::Error::other(format!(
                "目标不是普通文件：{}",
                destination.display()
            )));
        }
        for parent in relative
            .ancestors()
            .skip(1)
            .filter(|path| !path.as_os_str().is_empty())
        {
            let directory = target.join(parent);
            if !directory.try_exists()? {
                new_dirs.insert(parent.to_path_buf());
            } else if !directory.is_dir() {
                return Err(io::Error::other(format!(
                    "目标不是目录：{}",
                    directory.display()
                )));
            }
        }
        files.push(SaveFile {
            relative: path_to_journal_string(relative),
            had_original,
            digest: digest_file(&staged.join(relative))?,
            original_digest: None,
        });
    }
    Ok(SaveJournal {
        folder: folder.into(),
        files,
        new_dirs: new_dirs
            .into_iter()
            .map(|p| path_to_journal_string(&p))
            .collect(),
    })
}

fn restore_save_files(root: &Path, transaction: &Path, journal: &SaveJournal) -> io::Result<()> {
    if !is_valid_existing_folder_name(&journal.folder) {
        return Err(io::Error::other("保存恢复记录的目标目录无效"));
    }
    let target = root.join(&journal.folder);
    let staged = transaction.join("files");
    let originals = transaction.join("originals");
    for file in journal.files.iter().rev() {
        let relative = safe_journal_relative_path(&file.relative).map_err(io::Error::other)?;
        for base in [&target, &staged, &originals] {
            ensure_no_symlink_components(base, &relative).map_err(io::Error::other)?;
        }
        let destination = target.join(&relative);
        let backup = originals.join(&relative);
        let has_backup = backup.try_exists()?;
        if let Some(expected) = file.original_digest {
            let original = if has_backup { &backup } else { &destination };
            if digest_file(original)? != expected {
                return Err(io::Error::other(format!(
                    "保存中断后原文件已变更：{}",
                    original.display()
                )));
            }
        } else if !file.had_original && has_backup {
            return Err(io::Error::other("保存恢复记录与备份不一致"));
        }
        if !has_backup && (file.had_original || staged.join(&relative).try_exists()?) {
            continue;
        }
        if destination.try_exists()? {
            if !destination.is_file() || digest_file(&destination)? != file.digest {
                return Err(io::Error::other(format!(
                    "保存中断后文件已被更改：{}",
                    destination.display()
                )));
            }
            fs::remove_file(&destination)?;
        }
        if has_backup {
            move_save_file(&backup, &destination)?;
        }
    }
    for directory in journal.new_dirs.iter().rev() {
        let relative = safe_journal_relative_path(directory).map_err(io::Error::other)?;
        ensure_no_symlink_components(&target, &relative).map_err(io::Error::other)?;
        let _ = fs::remove_dir(target.join(relative));
    }
    Ok(())
}

fn rollback_save(root: &Path, transaction: &Path, journal: &SaveJournal) -> io::Result<()> {
    restore_save_files(root, transaction, journal)?;
    move_save_file(
        &transaction.join(SAVE_JOURNAL),
        &transaction.join("rolled-back.json"),
    )?;
    Ok(())
}

const SAVE_MARKER: &str = ".hsb-save-marker";
const SOURCE_PREFIX: &str = ".hsb-save-src-";
const SOURCE_RECOVERY: &str = "source-save-recovery";

// Source maps can live outside either configured Songs folder. Store the
// authority to recover them in app data, never in a user-supplied folder.
#[derive(serde::Deserialize, Serialize)]
struct SourceRecovery {
    root: PathBuf,
    staging_name: String,
    journal: SaveJournal,
}

fn source_record_path(data_root: &Path, canonical_root: &Path) -> io::Result<PathBuf> {
    let directory = data_root.join(SOURCE_RECOVERY);
    if is_symlink_or_reparse(&directory) {
        return Err(io::Error::other("源文件恢复目录不可为链接"));
    }
    let identity = canonical_root
        .to_str()
        .ok_or_else(|| io::Error::other("源目录编码无效"))?;
    #[cfg(windows)]
    let identity = identity.to_lowercase();
    let digest = Sha256::digest(identity.as_bytes());
    Ok(directory.join(format!("{digest:x}.json")))
}

fn register_source_save(
    data_root: &Path,
    root: &Path,
    staging: &Path,
    journal: &mut SaveJournal,
    allowed: &OsuDigests,
) -> io::Result<PathBuf> {
    let root = fs::canonicalize(root)?;
    let record = source_record_path(data_root, &root)?;
    let directory = record
        .parent()
        .ok_or_else(|| io::Error::other("保存记录路径缺少父目录"))?;
    fs::create_dir_all(directory)?;
    let target = root.join(&journal.folder);
    for file in &mut journal.files {
        if file.had_original {
            let relative = safe_journal_relative_path(&file.relative).map_err(io::Error::other)?;
            // Validate the same locked preimage used for rollback, before publishing any file.
            let name = file.relative.to_lowercase();
            let expected = if name.ends_with(".osu") {
                Some(allowed.get(&name).ok_or_else(|| {
                    io::Error::other(format!(
                        "源目录中已有未导入的同名谱面「{}」，已取消保存，未覆盖任何文件",
                        file.relative
                    ))
                })?)
            } else {
                None
            };
            let original = digest_file(&target.join(relative))?;
            if expected.is_some_and(|digest| *digest != original) {
                return Err(io::Error::other(format!(
                    "源目录中的谱面文件「{}」已被外部程序修改，已取消覆盖。请重新加载或另存为新副本。",
                    file.relative
                )));
            }
            file.original_digest = Some(original);
        }
    }
    let mut draft = tempfile::NamedTempFile::new_in(directory)?;
    let staging_name = staging
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| io::Error::other("暂存目录无效"))?;
    serde_json::to_writer(
        &mut draft,
        &serde_json::json!({
            "root": root, "staging_name": staging_name, "journal": journal
        }),
    )
    .map_err(io::Error::other)?;
    draft.as_file().sync_all()?;
    draft.persist_noclobber(&record).map_err(|e| e.error)?;
    Ok(record)
}

fn read_source_record(path: &Path) -> io::Result<SourceRecovery> {
    if is_symlink_or_reparse(path) {
        return Err(io::Error::other("源文件恢复记录不可为链接"));
    }
    serde_json::from_reader(io::BufReader::new(fs::File::open(path)?)).map_err(io::Error::other)
}

// A transaction directory in a user-controlled folder can change while the
// app is closed. Only remove staged files we can still identify and empty
// directories. An unexpected file must never be swept up with the backup.
fn cleanup_recovered_source(transaction: &Path, journal: &SaveJournal) {
    let staged = transaction.join("files");
    let originals = transaction.join("originals");
    for file in &journal.files {
        let Ok(relative) = safe_journal_relative_path(&file.relative) else {
            continue;
        };
        for base in [&staged, &originals] {
            if ensure_no_symlink_components(base, &relative).is_err() {
                continue;
            }
            let path = base.join(&relative);
            if base == &staged && path.is_file() && digest_file(&path).ok() == Some(file.digest) {
                let _ = fs::remove_file(path);
            }
            for parent in relative.ancestors().skip(1) {
                let _ = fs::remove_dir(base.join(parent));
            }
        }
    }
    let marker = transaction.join(SAVE_MARKER);
    if fs::symlink_metadata(&marker).is_ok_and(|meta| meta.is_file() && meta.len() == 0) {
        let _ = fs::remove_file(marker);
    }
    let _ = fs::remove_dir(transaction);
}

// Called under the same root lock as publication; re-read after acquiring
// it because another client may have already committed or rolled back.
fn recover_source_locked(data_root: &Path, root: &Path) -> io::Result<()> {
    let canonical = fs::canonicalize(root)?;
    let path = source_record_path(data_root, &canonical)?;
    if !path.try_exists()? {
        return Ok(());
    }
    let record = read_source_record(&path)?;
    if record.root != canonical
        || !is_valid_existing_folder_name(&record.staging_name)
        || !record.staging_name.starts_with(SOURCE_PREFIX)
        || record
            .journal
            .files
            .iter()
            .any(|f| f.had_original != f.original_digest.is_some())
    {
        return Err(io::Error::other("源文件恢复记录与目录不匹配"));
    }
    let transaction = canonical.join(&record.staging_name);
    if is_symlink_or_reparse(&transaction) || !transaction.is_dir() {
        return Err(io::Error::other("原始谱面暂存目录不可用"));
    }
    restore_save_files(&canonical, &transaction, &record.journal)?;
    fs::remove_file(path)?;
    cleanup_recovered_source(&transaction, &record.journal);
    Ok(())
}

pub fn recover_source_saves(data_root: &Path) -> io::Result<()> {
    let directory = data_root.join(SOURCE_RECOVERY);
    if !directory.try_exists()? {
        return Ok(());
    }
    if is_symlink_or_reparse(&directory) {
        return Err(io::Error::other("源文件恢复目录不可为链接"));
    }
    let mut result = Ok(());
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let recover = || -> io::Result<()> {
            let root = read_source_record(&path)?.root;
            if !root.is_absolute()
                || source_record_path(data_root, &root)? != path
                || is_symlink_or_reparse(&root)
                || fs::canonicalize(&root)? != root
            {
                return Err(io::Error::other("源目录已更改，保留恢复记录"));
            }
            let _lock = lock_save_root(&root)?;
            recover_source_locked(data_root, &root)
        };
        if let Err(error) = recover() {
            result = Err(error);
        }
    }
    result
}

fn recover_locked(root: &Path, exclude: Option<&Path>) -> io::Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let directory = entry.path();
        if exclude.is_some_and(|ex| ex == directory) {
            continue;
        }
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(SOURCE_PREFIX)
            || !entry
                .file_name()
                .to_string_lossy()
                .starts_with(".hsb-save-")
            || !entry.file_type()?.is_dir()
            || is_symlink_or_reparse(&directory)
        {
            continue;
        }
        let journal_path = directory.join(SAVE_JOURNAL);
        if is_symlink_or_reparse(&journal_path) {
            return Err(io::Error::other("拒绝使用符号链接保存恢复记录"));
        }
        match fs::read(&journal_path) {
            Ok(bytes) => {
                let journal: SaveJournal =
                    serde_json::from_slice(&bytes).map_err(io::Error::other)?;
                rollback_save(root, &directory, &journal)?;
                let _ = fs::remove_dir_all(&directory);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let done = directory.join("committed.json").is_file()
                    || directory.join("rolled-back.json").is_file();
                let has_marker = directory.join(SAVE_MARKER).is_file();
                let stale = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > std::time::Duration::from_secs(600));
                if done || (has_marker && stale) {
                    let _ = fs::remove_dir_all(&directory);
                }
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

pub fn recover_pending_saves(root: &Path) -> io::Result<()> {
    if !root.try_exists()? {
        return Ok(());
    }
    if is_symlink_or_reparse(root) {
        return Err(io::Error::other("拒绝在符号链接 Songs 目录中执行保存恢复"));
    }
    let _lock = lock_save_root(root)?;
    recover_locked(root, None)
}

fn publish_overwrite(
    root: &Path,
    staging: tempfile::TempDir,
    target: &Path,
    mut journal: SaveJournal,
    source: Option<(&OsuDigests, &Path)>,
    #[cfg(test)] after_backup: impl Fn(&Path, &Path),
) -> io::Result<()> {
    let pending = if let Some((allowed, data_root)) = source {
        register_source_save(data_root, root, staging.path(), &mut journal, allowed)?
    } else {
        let draft = staging.path().join("journal.tmp");
        let mut file = fs::File::create_new(&draft)?;
        serde_json::to_writer(&mut file, &journal).map_err(io::Error::other)?;
        file.sync_all()?;
        drop(file);
        let pending = staging.path().join(SAVE_JOURNAL);
        move_save_file(&draft, &pending)?;
        pending
    };
    let transaction = staging.keep();
    let result = (|| {
        for file in &mut journal.files {
            let relative = safe_journal_relative_path(&file.relative).map_err(io::Error::other)?;
            let destination = target.join(&relative);
            fs::create_dir_all(destination.parent().unwrap())?;
            if file.had_original {
                let backup = transaction.join("originals").join(&relative);
                fs::create_dir_all(backup.parent().unwrap())?;
                move_save_file(&destination, &backup)?;
                #[cfg(test)]
                after_backup(&destination, &backup);
                if let Some(expected) = file.original_digest {
                    let actual = digest_file(&backup)?;
                    if actual != expected {
                        // Only the in-flight rollback can trust what we just moved. On
                        // restart the original recovery record must remain conservative.
                        if !destination.try_exists()? {
                            file.original_digest = Some(actual);
                        }
                        return Err(io::Error::other(format!(
                            "源文件「{}」已被外部程序修改，已取消覆盖，请重新打开或另存为副本",
                            file.relative
                        )));
                    }
                }
            }
            move_save_file(&transaction.join("files").join(&relative), &destination)?;
        }
        if source.is_some() {
            fs::remove_file(&pending)
        } else {
            move_save_file(&pending, &transaction.join("committed.json"))
        }
    })();
    if result.is_err() {
        let rollback = if source.is_some() {
            restore_save_files(root, &transaction, &journal)
                .and_then(|()| fs::remove_file(&pending))
        } else {
            rollback_save(root, &transaction, &journal)
        };
        rollback.map_err(|error| {
            io::Error::other(format!(
                "原文件待恢复（{}）：{error}",
                transaction.display()
            ))
        })?;
    }
    let _ = fs::remove_dir_all(&transaction);
    result
}

/// Preserve the original Rust API for callers that use normal folder matching.
pub fn save_beatmap_zip_to_folder_checked(
    songs_root: &Path,
    existing_folder_name: Option<&str>,
    suggested_folder_name: &str,
    zip_bytes: &[u8],
    allow_target: impl FnOnce(&Path) -> bool,
) -> Result<LocalSaveResult, String> {
    save_beatmap_to_local_folder(
        songs_root,
        existing_folder_name,
        suggested_folder_name,
        zip_bytes,
        None,
        allow_target,
    )
}

/// Unpack a Stored (level-0) ZIP beatmap bundle into `<songs_root>/<folder_name>/`,
/// overwriting only the files included in the bundle while preserving any extra
/// user-placed files already in that folder.
pub fn save_beatmap_to_local_folder(
    songs_root: &Path,
    existing_folder_name: Option<&str>,
    suggested_folder_name: &str,
    zip_bytes: &[u8],
    force_new_folder: Option<bool>,
    allow_target: impl FnOnce(&Path) -> bool,
) -> Result<LocalSaveResult, String> {
    save_beatmap_zip_inner(
        songs_root,
        existing_folder_name,
        suggested_folder_name,
        zip_bytes,
        force_new_folder.unwrap_or(false),
        None,
        allow_target,
    )
}

pub fn save_beatmap_zip_to_source(
    data_root: &Path,
    songs_root: &Path,
    source: &Path,
    original_osu_digests: &OsuDigests,
    folder_name: &str,
    zip_bytes: &[u8],
) -> Result<LocalSaveResult, String> {
    let source = source.to_str().ok_or("源路径编码无效")?;
    save_beatmap_zip_inner(
        songs_root,
        Some(source),
        folder_name,
        zip_bytes,
        false,
        Some((original_osu_digests, data_root)),
        |target| target == Path::new(source),
    )
}

fn save_beatmap_zip_inner(
    songs_root: &Path,
    existing_folder_name: Option<&str>,
    suggested_folder_name: &str,
    zip_bytes: &[u8],
    force_new_folder: bool,
    source: Option<(&OsuDigests, &Path)>,
    allow_target: impl FnOnce(&Path) -> bool,
) -> Result<LocalSaveResult, String> {
    if zip_bytes.is_empty() {
        return Err("没有可写入的谱面数据".to_string());
    }
    if zip_bytes.len() > MAX_ARCHIVE_BYTES {
        return Err("谱面体积超过本地保存上限（256 MiB）".to_string());
    }

    let cursor = Cursor::new(zip_bytes);
    let mut archive =
        ZipArchive::new(cursor).map_err(|e| format!("解析本地保存数据包失败：{e}"))?;

    if archive.len() > MAX_ENTRY_COUNT {
        return Err("谱面文件数量超过本地保存上限".to_string());
    }

    // Pre-validate all entries and total uncompressed budget before touching disk.
    let mut total_bytes: u64 = 0;
    let mut entries: Vec<(usize, PathBuf)> = Vec::with_capacity(archive.len());
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取保存条目失败：{e}"))?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|e| format!("读取保存条目名称失败：{e}"))?;
        let rel = safe_relative_entry_path(&name)?;
        if !is_allowed_saved_beatmap_path(&rel) {
            return Err(format!("不允许保存的文件类型：{}", rel.display()));
        }
        total_bytes = total_bytes.saturating_add(entry.size());
        if total_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
            return Err("谱面解压后总大小超过本地保存上限（256 MiB）".to_string());
        }
        entries.push((i, rel));
    }

    if entries.is_empty() {
        return Err("没有可写入的谱面文件".to_string());
    }

    if is_symlink_or_reparse(songs_root) {
        return Err("拒绝写入符号链接目录".to_string());
    }
    fs::create_dir_all(songs_root).map_err(|e| format!("无法创建本地 Songs 保存目录：{e}"))?;
    let staging = tempfile::Builder::new()
        .prefix(if source.is_some() {
            SOURCE_PREFIX
        } else {
            ".hsb-save-"
        })
        .tempdir_in(songs_root)
        .map_err(|e| format!("创建保存暂存目录失败：{e}"))?;
    let _ = fs::File::create_new(staging.path().join(SAVE_MARKER));
    let staged = staging.path().join("files");
    fs::create_dir(&staged).map_err(|e| e.to_string())?;
    let mut remaining = MAX_TOTAL_UNCOMPRESSED_BYTES;
    for (idx, rel) in &entries {
        let entry = archive
            .by_index(*idx)
            .map_err(|e| format!("读取保存条目失败：{e}"))?;
        let dst = staged.join(rel);
        fs::create_dir_all(dst.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut output =
            fs::File::create_new(dst).map_err(|e| format!("暂存 {} 失败：{e}", rel.display()))?;
        let expected = entry.size();
        let size = io::copy(&mut entry.take(remaining + 1), &mut output)
            .map_err(|e| format!("读取文件 {} 失败：{e}", rel.display()))?;
        if size != expected || size > remaining {
            return Err("谱面文件长度异常或超出保存上限".to_string());
        }
        output
            .sync_all()
            .map_err(|e| format!("刷新暂存文件失败：{e}"))?;
        remaining -= size;
    }

    // A first save of a copy must ignore both a stale binding and any embedded set ID.
    let (existing_folder_name, incoming_set_id) = if force_new_folder {
        (None, None)
    } else {
        (
            existing_folder_name,
            extract_beatmap_set_id_from_dir(&staged),
        )
    };

    let _lock = lock_save_root(songs_root).map_err(|e| format!("锁定本地保存目录失败：{e}"))?;
    if let Some((_, data_root)) = source {
        recover_source_locked(data_root, songs_root)
    } else {
        recover_locked(songs_root, Some(staging.path()))
    }
    .map_err(|e| format!("恢复上次保存失败：{e}"))?;
    let (folder_name, target_dir) = resolve_target_folder(
        songs_root,
        existing_folder_name,
        suggested_folder_name,
        incoming_set_id,
    )?;
    if !allow_target(&target_dir) {
        return Err(if source.is_some() {
            "源路径中的谱面身份已更改，已取消写入".into()
        } else {
            "本地保存目标属于受保护的根目录或路径不安全，已取消写入".into()
        });
    }
    if is_symlink_or_reparse(&target_dir) {
        return Err(format!("拒绝写入符号链接目录：{}", target_dir.display()));
    }
    let mut written_osu_digests = OsuDigests::new();
    if !target_dir.try_exists().map_err(|e| e.to_string())? {
        if source.is_some() {
            return Err("源路径已不存在，已取消写入".into());
        }
        move_save_file(&staged, &target_dir).map_err(|e| format!("提交谱面文件夹失败：{e}"))?;
    } else if force_new_folder {
        return Err("新谱面目录已被占用，已取消覆盖，请重试".into());
    } else {
        let journal = pending_save(&target_dir, &staged, &folder_name, &entries)
            .map_err(|e| format!("准备本地保存失败：{e}"))?;
        if source.is_some() {
            // Only report our staged bytes after commit. A later disk read could absorb an external edit.
            for file in &journal.files {
                let name = file.relative.to_lowercase();
                if name.ends_with(".osu") {
                    written_osu_digests.insert(name, file.digest);
                }
            }
        }
        publish_overwrite(
            songs_root,
            staging,
            &target_dir,
            journal,
            source,
            #[cfg(test)]
            |_, _| {},
        )
        .map_err(|e| format!("本地保存失败：{e}"))?;
    }
    let written_files = entries.len();

    Ok(LocalSaveResult {
        folder_name,
        folder_path: target_dir.to_string_lossy().replace('\\', "/"),
        root_path: songs_root.to_string_lossy().replace('\\', "/"),
        written_files,
        written_osu_digests,
        written_osu_names: entries
            .iter()
            .map(|(_, path)| path_to_journal_string(path))
            .filter(|name| name.to_ascii_lowercase().ends_with(".osu"))
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn save_beatmap_zip_to_folder(
        root: &Path,
        existing: Option<&str>,
        suggested: &str,
        bytes: &[u8],
    ) -> Result<LocalSaveResult, String> {
        save_beatmap_zip_to_folder_checked(root, existing, suggested, bytes, |_| true)
    }

    #[test]
    fn metadata_scan_limits_the_reader_and_rejects_a_partial_identity() {
        let mut input = Vec::from(&b"[Metadata]\n"[..]);
        let filler = METADATA_SCAN_LIMIT - input.len() - b"\nBeatmapSetID:12".len();
        input.resize(input.len() + filler, b'x');
        input.extend_from_slice(b"\nBeatmapSetID:1234\n");
        let mut cursor = Cursor::new(input);
        assert_eq!(extract_beatmap_set_id(&mut cursor), None);
        assert_eq!(cursor.position(), METADATA_SCAN_LIMIT as u64);

        let mut unbroken = Cursor::new(vec![b'x'; METADATA_SCAN_LIMIT * 4]);
        assert_eq!(extract_beatmap_set_id(&mut unbroken), None);
        assert_eq!(unbroken.position(), METADATA_SCAN_LIMIT as u64);
        assert_eq!(
            extract_beatmap_set_id(&b"[Metadata]\nBeatmapSetID:1234"[..]),
            Some(1234)
        );
    }

    fn make_stored_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            for (name, data) in files {
                zw.start_file(*name, opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
        }
        cursor.into_inner()
    }

    #[test]
    fn sanitizes_illegal_and_reserved_folder_names() {
        assert_eq!(
            sanitize_folder_name("12345 Artist:A / Title?*"),
            "12345 Artist_A _ Title__"
        );
        assert_eq!(sanitize_folder_name("   ...  "), "beatmap");
        assert_eq!(sanitize_folder_name("CON"), "_CON");
        assert_eq!(sanitize_folder_name("Track Name... "), "Track Name");
    }

    #[test]
    fn creates_folder_appends_suffix_for_collisions_and_preserves_extra_files() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let zip1 = make_stored_zip(&[
            (
                "Artist - Title (Mapper) [Hard].osu",
                b"osu file format v14\n",
            ),
            ("audio.mp3", b"mp3-bytes"),
            ("sb/bg.png", b"png-bytes"),
        ]);

        // First project creates base folder
        let r1 = save_beatmap_zip_to_folder(&songs, None, "100 Artist - Title", &zip1).unwrap();
        assert_eq!(r1.folder_name, "100 Artist - Title");
        assert_eq!(r1.written_files, 3);
        let dir1 = songs.join(&r1.folder_name);
        assert_eq!(
            fs::read(dir1.join("Artist - Title (Mapper) [Hard].osu")).unwrap(),
            b"osu file format v14\n"
        );
        assert_eq!(
            fs::read(dir1.join("sb").join("bg.png")).unwrap(),
            b"png-bytes"
        );

        // User places an extra custom file in that folder
        fs::write(dir1.join("my_notes.txt"), b"keep-me").unwrap();

        // Same project re-saves with existing_folder_name -> overwrites in place and preserves my_notes.txt
        let zip2 = make_stored_zip(&[(
            "Artist - Title (Mapper) [Hard].osu",
            b"osu file format v14\nupdated",
        )]);
        let r2 =
            save_beatmap_zip_to_folder(&songs, Some(&r1.folder_path), "100 Artist - Title", &zip2)
                .unwrap();
        assert_eq!(r2.folder_name, r1.folder_name);
        assert_eq!(
            fs::read(dir1.join("Artist - Title (Mapper) [Hard].osu")).unwrap(),
            b"osu file format v14\nupdated"
        );
        assert_eq!(fs::read(dir1.join("my_notes.txt")).unwrap(), b"keep-me");

        // A save without a verified binding must preserve an unidentified map.
        let r3 = save_beatmap_zip_to_folder(&songs, None, "100 Artist - Title", &zip1).unwrap();
        assert_eq!(r3.folder_name, "100 Artist - Title (2)");
        assert_eq!(
            fs::read(dir1.join("Artist - Title (Mapper) [Hard].osu")).unwrap(),
            b"osu file format v14\nupdated"
        );
        assert_eq!(fs::read(dir1.join("my_notes.txt")).unwrap(), b"keep-me");
    }

    #[test]
    fn force_new_folder_never_reuses_a_matching_set_or_a_previous_binding() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path();
        let original = songs.join("Map");
        fs::create_dir(&original).unwrap();
        let before = b"[Metadata]\nBeatmapSetID:12345\nTitle:Original";
        fs::write(original.join("map.osu"), before).unwrap();
        let after = b"[Metadata]\nBeatmapSetID:12345\nTitle:Copy";
        let zip = make_stored_zip(&[("map.osu", after)]);
        let copy =
            save_beatmap_to_local_folder(songs, None, "Map", &zip, Some(true), |_| true).unwrap();
        assert_eq!(copy.folder_name, "Map (2)");
        assert_eq!(fs::read(original.join("map.osu")).unwrap(), before);
        assert_eq!(fs::read(songs.join("Map (2)/map.osu")).unwrap(), after);
        let named =
            save_beatmap_to_local_folder(songs, None, "Map (Live Copy)", &zip, Some(true), |_| {
                true
            })
            .unwrap();
        assert_eq!(named.folder_name, "Map (Live Copy)");
        let next =
            save_beatmap_to_local_folder(songs, original.to_str(), "Map", &zip, Some(true), |_| {
                true
            })
            .unwrap();
        assert_eq!(next.folder_name, "Map (3)");
        let rebound = save_beatmap_to_local_folder(
            songs,
            Some(&copy.folder_path),
            "Map",
            &zip,
            Some(false),
            |_| true,
        )
        .unwrap();
        assert_eq!(rebound.folder_path, copy.folder_path);
        assert_eq!(fs::read(original.join("map.osu")).unwrap(), before);
    }

    #[test]
    fn force_new_folder_refuses_a_directory_created_during_target_validation() {
        let tmp = tempfile::tempdir().unwrap();
        let zip = make_stored_zip(&[("map.osu", b"copy")]);
        let result =
            save_beatmap_to_local_folder(tmp.path(), None, "Map", &zip, Some(true), |path| {
                fs::create_dir(path).unwrap();
                fs::write(path.join("map.osu"), b"external").unwrap();
                true
            });
        assert!(result.unwrap_err().contains("已被占用"));
        assert_eq!(
            fs::read(tmp.path().join("Map/map.osu")).unwrap(),
            b"external"
        );
    }

    #[test]
    fn matches_existing_folder_by_beatmap_set_id_even_with_different_folder_name() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let existing = songs.join("12345 Custom Folder Name");
        fs::create_dir_all(&existing).unwrap();
        fs::write(
            existing.join("old.osu"),
            b"\xef\xbb\xbfosu file format v14\n[Metadata]\nBeatmapSetID:12345\n[HitObjects]\n",
        )
        .unwrap();
        fs::write(existing.join("extra.txt"), b"keep").unwrap();

        let incoming = make_stored_zip(&[(
            "Artist - Title (Mapper) [Insane].osu",
            b"osu file format v14\n[Metadata]\nTitle:Title\nBeatmapSetID:12345\n",
        )]);
        let res =
            save_beatmap_zip_to_folder(&songs, None, "12345 Artist - Title", &incoming).unwrap();
        assert_eq!(res.folder_name, "12345 Custom Folder Name");
        assert!(!songs.join("12345 Artist - Title").exists());
        assert!(existing
            .join("Artist - Title (Mapper) [Insane].osu")
            .is_file());
        assert_eq!(fs::read(existing.join("extra.txt")).unwrap(), b"keep");
    }

    #[test]
    fn matches_unsubmitted_map_by_full_binding_without_creating_duplicate() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let zip1 = make_stored_zip(&[(
            "Artist - Unsubmitted (Mapper) [Normal].osu",
            b"osu file format v14\n[Metadata]\nBeatmapSetID:-1\n",
        )]);
        let r1 = save_beatmap_zip_to_folder(&songs, None, "Artist - Unsubmitted", &zip1).unwrap();
        assert_eq!(r1.folder_name, "Artist - Unsubmitted");

        let zip2 = make_stored_zip(&[(
            "Artist - Unsubmitted (Mapper) [Normal].osu",
            b"osu file format v14\n[Metadata]\nBeatmapSetID:-1\n# edited\n",
        )]);
        let r2 = save_beatmap_zip_to_folder(
            &songs,
            Some(&r1.folder_path),
            "Artist - Unsubmitted",
            &zip2,
        )
        .unwrap();
        assert_eq!(r2.folder_name, "Artist - Unsubmitted");
        assert!(!songs.join("Artist - Unsubmitted (2)").exists());
    }

    #[test]
    fn avoids_clobbering_different_beatmap_set_id_on_same_folder_name() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let existing = songs.join("Shared Name");
        fs::create_dir_all(&existing).unwrap();
        fs::write(
            existing.join("map.osu"),
            b"osu file format v14\n[Metadata]\nBeatmapSetID:111\n",
        )
        .unwrap();

        let incoming = make_stored_zip(&[(
            "map.osu",
            b"osu file format v14\n[Metadata]\nBeatmapSetID:222\n",
        )]);
        let res = save_beatmap_zip_to_folder(&songs, None, "Shared Name", &incoming).unwrap();
        assert_eq!(res.folder_name, "Shared Name (2)");
        assert!(fs::read_to_string(existing.join("map.osu"))
            .unwrap()
            .contains("BeatmapSetID:111"));
    }

    #[test]
    fn changed_root_and_old_basename_bindings_preserve_unrelated_maps() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("old Songs");
        let new = tmp.path().join("new Songs");
        let incoming = make_stored_zip(&[("map.osu", b"[Metadata]\nBeatmapSetID:-1\nnew map")]);
        let binding = save_beatmap_zip_to_folder(&old, None, "Map", &incoming).unwrap();
        let occupied = new.join("Map");
        fs::create_dir_all(&occupied).unwrap();
        fs::write(occupied.join("map.osu"), b"unrelated draft").unwrap();
        for hint in [binding.folder_path.as_str(), "Map"] {
            let saved = save_beatmap_zip_to_folder(&new, Some(hint), "Map", &incoming).unwrap();
            assert_ne!(saved.folder_name, "Map");
            assert_eq!(
                fs::read(occupied.join("map.osu")).unwrap(),
                b"unrelated draft"
            );
        }
    }

    #[test]
    fn source_save_receipt_allows_only_committed_difficulties_on_resave() {
        let tmp = tempfile::tempdir().unwrap();
        let map = tmp.path().join("Map");
        fs::create_dir(&map).unwrap();
        fs::write(map.join("other.osu"), b"unrelated").unwrap();
        let mut allowed = OsuDigests::new();
        let save = |digests: &OsuDigests, entries: &[(&str, &[u8])]| {
            save_beatmap_zip_to_source(
                &tmp.path().join("data"),
                tmp.path(),
                &map,
                digests,
                "Map",
                &make_stored_zip(entries),
            )
        };
        let receipt = save(&allowed, &[("new.osu", b"first"), ("a.wav", b"sample")]).unwrap();
        let json = serde_json::to_value(&receipt).unwrap();
        assert_eq!(json["writtenOsuNames"], serde_json::json!(["new.osu"]));
        assert!(json.get("writtenOsuDigests").is_none());
        assert_eq!(receipt.written_osu_digests.len(), 1);
        allowed.extend(receipt.written_osu_digests);
        let second = save(&allowed, &[("new.osu", b"second")]).unwrap();
        assert!(save(&allowed, &[("new.osu", b"stale")])
            .unwrap_err()
            .contains("外部程序修改"));
        allowed.extend(second.written_osu_digests);
        let err = save(&allowed, &[("new.osu", b"third"), ("other.osu", b"wrong")]).unwrap_err();
        assert!(err.contains("未导入"));
        assert_eq!(fs::read(map.join("new.osu")).unwrap(), b"second");
        assert_eq!(fs::read(map.join("other.osu")).unwrap(), b"unrelated");
    }

    #[test]
    fn source_save_rechecks_the_moved_original_before_publishing() {
        for occupied in [false, true] {
            let data = tempfile::tempdir().unwrap();
            let root = tempfile::tempdir().unwrap();
            let target = root.path().join("Map");
            let staging = tempfile::Builder::new()
                .prefix(SOURCE_PREFIX)
                .tempdir_in(root.path())
                .unwrap();
            let staged = staging.path().join("files");
            let backup = staging.path().join("originals/b.osu");
            fs::create_dir(&target).unwrap();
            fs::create_dir(&staged).unwrap();
            let mut allowed = OsuDigests::new();
            for name in ["a.osu", "b.osu"] {
                fs::write(target.join(name), b"old").unwrap();
                fs::write(staged.join(name), b"ours").unwrap();
                allowed.insert(name.into(), Sha256::digest(b"old").into());
            }
            let journal = pending_save(
                &target,
                &staged,
                "Map",
                &[(0, "a.osu".into()), (1, "b.osu".into())],
            )
            .unwrap();
            let result = publish_overwrite(
                root.path(),
                staging,
                &target,
                journal,
                Some((&allowed, data.path())),
                |dest, moved| {
                    if moved == backup {
                        // The external editor wrote the file after registration.
                        fs::write(moved, b"latest").unwrap();
                        if occupied {
                            fs::write(dest, b"another writer").unwrap();
                        }
                    }
                },
            );
            assert!(result.is_err());
            if occupied {
                assert_eq!(fs::read(target.join("b.osu")).unwrap(), b"another writer");
                assert_eq!(fs::read(&backup).unwrap(), b"latest");
                assert!(recover_source_saves(data.path()).is_err());
                assert_eq!(fs::read(&backup).unwrap(), b"latest");
            } else {
                assert_eq!(fs::read(target.join("a.osu")).unwrap(), b"old");
                assert_eq!(fs::read(target.join("b.osu")).unwrap(), b"latest");
                recover_source_saves(data.path()).unwrap();
            }
        }
    }

    #[test]
    fn source_save_blocks_external_edits_to_a_sibling_before_any_write() {
        let tmp = tempfile::tempdir().unwrap();
        let map = tmp.path().join("Map");
        fs::create_dir(&map).unwrap();
        let before = b"[General]\nAudioFilename: a.mp3\n[Metadata]\nTitle:Old";
        let external = b"[General]\nAudioFilename: a.mp3\n[Metadata]\nTitle:New";
        fs::write(map.join("a.osu"), before).unwrap();
        fs::write(map.join("Hard.osu"), before).unwrap();
        let imported = crate::files::pack_local_osu_with_audio(&map.join("a.osu"))
            .unwrap()
            .original_osu_digests;
        fs::write(map.join("Hard.osu"), external).unwrap();
        let zip = make_stored_zip(&[
            ("a.osu", b"edited"),
            ("sample.wav", b"added"),
            ("Hard.osu", b"edited sibling"),
        ]);
        let err = save_beatmap_zip_to_source(
            &tmp.path().join("data"),
            tmp.path(),
            &map,
            &imported,
            "Map",
            &zip,
        )
        .unwrap_err();
        assert!(
            err.contains("Hard.osu") && err.contains("外部程序修改"),
            "{err}"
        );
        assert_eq!(fs::read(map.join("a.osu")).unwrap(), before);
        assert_eq!(fs::read(map.join("Hard.osu")).unwrap(), external);
        assert!(!map.join("sample.wav").exists());
    }

    #[test]
    fn source_save_refuses_unimported_same_name_with_different_audio_before_any_write() {
        let tmp = tempfile::tempdir().unwrap();
        let map = tmp.path().join("Map");
        fs::create_dir(&map).unwrap();
        fs::write(map.join("original.osu"), "[General]\nAudioFilename: a.mp3").unwrap();
        fs::write(map.join("other.osu"), "[General]\nAudioFilename: b.mp3").unwrap();
        let zip = make_stored_zip(&[
            ("original.osu", b"changed"),
            ("other.osu", b"[General]\nAudioFilename: a.mp3"),
        ]);
        let imported = crate::files::pack_local_osu_with_audio(&map.join("original.osu"))
            .unwrap()
            .original_osu_digests;
        let err = save_beatmap_zip_to_source(
            &tmp.path().join("data"),
            tmp.path(),
            &map,
            &imported,
            "Map",
            &zip,
        )
        .unwrap_err();
        assert!(err.contains("other.osu") && err.contains("未导入"), "{err}");
        assert_eq!(
            fs::read_to_string(map.join("other.osu")).unwrap(),
            "[General]\nAudioFilename: b.mp3"
        );
        assert_eq!(
            fs::read_to_string(map.join("original.osu")).unwrap(),
            "[General]\nAudioFilename: a.mp3"
        );
        let valid = make_stored_zip(&[("original.osu", b"edited"), ("new.osu", b"added")]);
        save_beatmap_zip_to_source(
            &tmp.path().join("data"),
            tmp.path(),
            &map,
            &imported,
            "Map",
            &valid,
        )
        .unwrap();
        assert_eq!(fs::read(map.join("original.osu")).unwrap(), b"edited");
        assert_eq!(fs::read(map.join("new.osu")).unwrap(), b"added");
    }

    #[test]
    fn bound_folder_with_wrong_id_relocates_by_identity_and_exact_source_refuses() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let wrong = root.join("Map");
        let right = root.join("renamed");
        fs::create_dir(&wrong).unwrap();
        fs::create_dir(&right).unwrap();
        fs::write(wrong.join("map.osu"), b"[Metadata]\nBeatmapSetID:111").unwrap();
        fs::write(right.join("map.osu"), b"[Metadata]\nBeatmapSetID:222").unwrap();
        let zip = make_stored_zip(&[("map.osu", b"[Metadata]\nBeatmapSetID:222\nchanged")]);
        assert!(save_beatmap_zip_to_source(
            &tmp.path().join("data"),
            root,
            &wrong,
            &OsuDigests::from([(
                "map.osu".into(),
                digest_file(&wrong.join("map.osu")).unwrap()
            )]),
            "Map",
            &zip
        )
        .is_err());
        let saved = save_beatmap_zip_to_folder(root, wrong.to_str(), "Map", &zip).unwrap();
        assert_eq!(saved.folder_name, "renamed");
        assert_eq!(
            fs::read(wrong.join("map.osu")).unwrap(),
            b"[Metadata]\nBeatmapSetID:111"
        );
        assert_eq!(
            fs::read(right.join("map.osu")).unwrap(),
            b"[Metadata]\nBeatmapSetID:222\nchanged"
        );
    }

    #[test]
    fn failed_resave_restores_previous_files_and_preserves_extras() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let map = songs.join("Map");
        fs::create_dir_all(map.join("occupied")).unwrap();
        fs::write(map.join("track.osu"), b"original").unwrap();
        fs::write(map.join("notes"), b"extra").unwrap();
        let update = make_stored_zip(&[
            ("track.osu", b"edited"),
            ("new/audio.wav", b"new"),
            ("occupied", b"file"),
        ]);
        assert!(save_beatmap_zip_to_folder(&songs, map.to_str(), "Map", &update).is_err());
        assert_eq!(fs::read(map.join("track.osu")).unwrap(), b"original");
        assert_eq!(fs::read(map.join("notes")).unwrap(), b"extra");
        assert!(!map.join("new").exists());
        assert!(map.join("occupied").is_dir());
        assert_eq!(fs::read_dir(&songs).unwrap().count(), 1);
    }

    #[test]
    fn restores_only_registered_sources_across_roots_and_preserves_conflicts() {
        let data = tempfile::tempdir().unwrap();
        let client = data.path().join("Songs");
        let source = tempfile::tempdir().unwrap();
        let root = source.path();
        let target = root.join("Map");
        let transaction = root.join(".hsb-save-src-test");
        let staged = transaction.join("files");
        let originals = transaction.join("originals");
        let foreign = root.join(".hsb-save-unknown");
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join(SAVE_JOURNAL), b"not a trusted journal").unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&staged).unwrap();
        fs::create_dir_all(&originals).unwrap();
        fs::write(target.join("a.osu"), b"original").unwrap();
        fs::write(staged.join("a.osu"), b"new").unwrap();
        fs::write(staged.join("b.wav"), b"added").unwrap();
        let mut journal = pending_save(
            &target,
            &staged,
            "Map",
            &[(0, "a.osu".into()), (1, "b.wav".into())],
        )
        .unwrap();
        let allowed = OsuDigests::from([("a.osu".into(), Sha256::digest(b"original").into())]);
        let record =
            register_source_save(data.path(), root, &transaction, &mut journal, &allowed).unwrap();
        move_save_file(&target.join("a.osu"), &originals.join("a.osu")).unwrap();
        move_save_file(&staged.join("b.wav"), &target.join("b.wav")).unwrap();
        // A third-party change must stop recovery without discarding the backup.
        fs::write(target.join("b.wav"), b"changed").unwrap();
        recover_pending_saves(&client).unwrap();
        assert!(recover_source_saves(data.path()).is_err());
        assert!(record.exists());
        assert_eq!(fs::read(originals.join("a.osu")).unwrap(), b"original");
        assert_eq!(fs::read(target.join("b.wav")).unwrap(), b"changed");
        fs::write(target.join("b.wav"), b"added").unwrap();
        recover_source_saves(data.path()).unwrap();
        recover_source_saves(data.path()).unwrap();
        assert_eq!(fs::read(target.join("a.osu")).unwrap(), b"original");
        assert!(!target.join("b.wav").exists());
        assert!(!record.exists() && !transaction.exists());
        save_beatmap_zip_to_source(
            data.path(),
            root,
            &target,
            &allowed,
            "Map",
            &make_stored_zip(&[("a.osu", b"saved")]),
        )
        .unwrap();
        recover_source_saves(data.path()).unwrap();
        assert_eq!(fs::read(target.join("a.osu")).unwrap(), b"saved");
        assert!(foreign.join(SAVE_JOURNAL).exists());
    }

    #[test]
    fn interrupted_source_recovery_verifies_nested_backups_and_preserves_unknown_files() {
        let data = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        let root = source.path();
        let target = root.join("Map");
        let transaction = root.join(".hsb-save-src-nested");
        let staged = transaction.join("files");
        let originals = transaction.join("originals");
        for dir in [&target, &staged, &originals] {
            fs::create_dir_all(dir.join("samples")).unwrap();
        }
        let relative = Path::new("samples").join("hit.wav");
        let backup = originals.join(&relative);
        let extra = originals.join("other.wav");
        fs::write(target.join(&relative), b"original").unwrap();
        fs::write(staged.join(&relative), b"new").unwrap();
        let mut journal = pending_save(&target, &staged, "Map", &[(0, relative.clone())]).unwrap();
        let record = register_source_save(
            data.path(),
            root,
            &transaction,
            &mut journal,
            &OsuDigests::new(),
        )
        .unwrap();
        move_save_file(&target.join(&relative), &backup).unwrap();
        move_save_file(&staged.join(&relative), &target.join(&relative)).unwrap();
        fs::write(&backup, b"changed").unwrap();
        fs::write(&extra, b"unrelated").unwrap();
        assert!(recover_source_saves(data.path()).is_err());
        assert!(record.exists());
        assert_eq!(fs::read(target.join(&relative)).unwrap(), b"new");
        assert_eq!(fs::read(&backup).unwrap(), b"changed");
        fs::write(&backup, b"original").unwrap();
        recover_source_saves(data.path()).unwrap();
        assert!(!record.exists());
        assert_eq!(fs::read(target.join(&relative)).unwrap(), b"original");
        assert_eq!(fs::read(extra).unwrap(), b"unrelated");
    }

    #[test]
    fn restores_interrupted_save_on_reopen() {
        check_interrupted_save("Map");
    }

    #[test]
    fn leading_space_recovery_preserves_folder_and_originals() {
        check_interrupted_save(" 12345 Artist - Title");
    }

    #[test]
    fn leading_space_existing_names_still_reject_invalid_components() {
        assert!(is_valid_existing_folder_name(" 12345 Artist - Title"));
        assert_eq!(sanitize_folder_name(" Unsubmitted Map"), "Unsubmitted Map");
        for bad in [
            "", "  ", ".", "..", " .", " ..", "x ", "x.", "x/y", "x\\y", "x:y", "<", ">", "\"",
            "|", "?", "*", "\tx", "\rx", "\nx", "\x7fx", " CON.txt", "NUL", " LPT1",
        ] {
            assert!(!is_valid_existing_folder_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn leading_space_unsubmitted_source_saves_in_place() {
        let root = tempfile::tempdir().unwrap();
        let map = root.path().join(" Unsubmitted Map");
        fs::create_dir(&map).unwrap();
        let path = map.join("a.osu");
        fs::write(
            &path,
            b"[General]\nAudioFilename: a.mp3\n[Metadata]\nBeatmapSetID:-1",
        )
        .unwrap();
        let digests = crate::files::pack_local_osu_with_audio(&path)
            .unwrap()
            .original_osu_digests;
        let edited = b"[Metadata]\nBeatmapSetID:-1\nTitle:Edited";
        save_beatmap_zip_to_source(
            &root.path().join("data"),
            root.path(),
            &map,
            &digests,
            "Unsubmitted Map",
            &make_stored_zip(&[("a.osu", edited)]),
        )
        .unwrap();
        assert_eq!(fs::read(path).unwrap(), edited);
        assert!(!root.path().join("Unsubmitted Map").exists());
    }

    fn check_interrupted_save(name: &str) {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join(name);
        let transaction = root.path().join(".hsb-save-interrupted");
        let staged = transaction.join("files");
        let originals = transaction.join("originals");
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&staged).unwrap();
        fs::create_dir_all(&originals).unwrap();
        fs::write(
            target.join("identity.osu"),
            b"[Metadata]\nBeatmapSetID:12345",
        )
        .unwrap();
        assert_eq!(
            resolve_target_folder(root.path(), None, "Suggested", Some(12345)).unwrap(),
            (name.to_owned(), target.clone())
        );
        fs::write(target.join("track.osu"), b"original").unwrap();
        fs::write(target.join("notes"), b"keep").unwrap();
        fs::write(staged.join("track.osu"), b"edited").unwrap();
        fs::write(staged.join("sample.wav"), b"sample").unwrap();
        let entries = [
            (0, PathBuf::from("track.osu")),
            (1, PathBuf::from("sample.wav")),
        ];
        let journal = pending_save(&target, &staged, name, &entries).unwrap();
        fs::write(
            transaction.join(SAVE_JOURNAL),
            serde_json::to_vec(&journal).unwrap(),
        )
        .unwrap();
        move_save_file(&target.join("track.osu"), &originals.join("track.osu")).unwrap();
        move_save_file(&staged.join("sample.wav"), &target.join("sample.wav")).unwrap();
        recover_pending_saves(root.path()).unwrap();
        recover_pending_saves(root.path()).unwrap();
        assert_eq!(fs::read(target.join("track.osu")).unwrap(), b"original");
        assert_eq!(fs::read(target.join("notes")).unwrap(), b"keep");
        assert!(!target.join("sample.wav").exists());
        assert!(!transaction.exists());
    }

    #[test]
    fn concurrent_first_saves_serialize_same_map_and_separate_distinct_sets() {
        let temp = tempfile::tempdir().unwrap();
        let songs = temp.path().join("Songs");
        let archive_same = make_stored_zip(&[("map.osu", b"[Metadata]\nBeatmapSetID:99\n")]);
        std::thread::scope(|scope| {
            let save = || save_beatmap_zip_to_folder(&songs, None, "Map", &archive_same).unwrap();
            let first = scope.spawn(save);
            let second = save();
            assert_eq!(first.join().unwrap().folder_name, "Map");
            assert_eq!(second.folder_name, "Map");
        });

        let archive_a = make_stored_zip(&[(
            "map.osu",
            b"osu file format v14\n[Metadata]\nBeatmapSetID:101\n",
        )]);
        let archive_b = make_stored_zip(&[(
            "map.osu",
            b"osu file format v14\n[Metadata]\nBeatmapSetID:202\n",
        )]);
        std::thread::scope(|scope| {
            let first = scope.spawn(|| {
                save_beatmap_zip_to_folder(&songs, None, "SameTitle", &archive_a).unwrap()
            });
            let second = save_beatmap_zip_to_folder(&songs, None, "SameTitle", &archive_b).unwrap();
            assert_ne!(first.join().unwrap().folder_name, second.folder_name);
        });
    }

    #[test]
    fn rejects_path_traversal_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let bad_zip = make_stored_zip(&[("../escape.osu", b"nope")]);
        let err = save_beatmap_zip_to_folder(&songs, None, "Map", &bad_zip).unwrap_err();
        assert!(err.contains("跳出目标目录") || err.contains("非法"));
    }

    #[test]
    fn restores_interrupted_nested_save_on_reopen() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("Map");
        fs::create_dir_all(target.join("sb")).unwrap();
        fs::write(target.join("sb").join("bg.png"), b"old-bg").unwrap();
        fs::write(target.join("notes.txt"), b"keep").unwrap();

        // 1. Forward-slash normalized journal (new format) with both overwritten and new nested files.
        let tx1 = root.path().join(".hsb-save-nested");
        let staged1 = tx1.join("files");
        let orig1 = tx1.join("originals");
        fs::create_dir_all(staged1.join("sb").join("frames")).unwrap();
        fs::create_dir_all(orig1.join("sb")).unwrap();
        fs::write(staged1.join("sb").join("bg.png"), b"new-bg").unwrap();
        fs::write(
            staged1.join("sb").join("frames").join("new.png"),
            b"new-frame",
        )
        .unwrap();
        let entries = [
            (0, PathBuf::from("sb/bg.png")),
            (1, PathBuf::from("sb/frames/new.png")),
        ];
        let journal = pending_save(&target, &staged1, "Map", &entries).unwrap();
        assert_eq!(journal.files[0].relative, "sb/bg.png");
        assert_eq!(journal.files[1].relative, "sb/frames/new.png");
        assert!(journal.new_dirs.contains(&"sb/frames".to_string()));
        fs::write(
            tx1.join(SAVE_JOURNAL),
            serde_json::to_vec(&journal).unwrap(),
        )
        .unwrap();

        move_save_file(
            &target.join("sb").join("bg.png"),
            &orig1.join("sb").join("bg.png"),
        )
        .unwrap();
        fs::create_dir_all(target.join("sb").join("frames")).unwrap();
        move_save_file(
            &staged1.join("sb").join("frames").join("new.png"),
            &target.join("sb").join("frames").join("new.png"),
        )
        .unwrap();

        recover_pending_saves(root.path()).unwrap();
        assert_eq!(
            fs::read(target.join("sb").join("bg.png")).unwrap(),
            b"old-bg"
        );
        assert!(!target.join("sb").join("frames").exists());
        assert!(!tx1.exists());

        // 2. Legacy Windows-backslash journal format must also recover cleanly on Windows.
        #[cfg(windows)]
        {
            let tx2 = root.path().join(".hsb-save-legacy-backslash");
            let staged2 = tx2.join("files");
            let orig2 = tx2.join("originals");
            fs::create_dir_all(staged2.join("sb").join("frames")).unwrap();
            fs::create_dir_all(orig2.join("sb")).unwrap();
            fs::write(staged2.join("sb").join("bg.png"), b"new-bg-2").unwrap();
            fs::write(
                staged2.join("sb").join("frames").join("new.png"),
                b"new-frame-2",
            )
            .unwrap();
            let legacy_journal = SaveJournal {
                folder: "Map".to_string(),
                files: vec![
                    SaveFile {
                        relative: r"sb\bg.png".to_string(),
                        original_digest: None,
                        had_original: true,
                        digest: digest_file(&staged2.join("sb").join("bg.png")).unwrap(),
                    },
                    SaveFile {
                        relative: r"sb\frames\new.png".to_string(),
                        original_digest: None,
                        had_original: false,
                        digest: digest_file(&staged2.join("sb").join("frames").join("new.png"))
                            .unwrap(),
                    },
                ],
                new_dirs: vec![r"sb\frames".to_string()],
            };
            fs::write(
                tx2.join(SAVE_JOURNAL),
                serde_json::to_vec(&legacy_journal).unwrap(),
            )
            .unwrap();
            move_save_file(
                &target.join("sb").join("bg.png"),
                &orig2.join("sb").join("bg.png"),
            )
            .unwrap();
            fs::create_dir_all(target.join("sb").join("frames")).unwrap();
            move_save_file(
                &staged2.join("sb").join("frames").join("new.png"),
                &target.join("sb").join("frames").join("new.png"),
            )
            .unwrap();

            recover_pending_saves(root.path()).unwrap();
            assert_eq!(
                fs::read(target.join("sb").join("bg.png")).unwrap(),
                b"old-bg"
            );
            assert!(!target.join("sb").join("frames").exists());
            assert!(!tx2.exists());
        }

        // Subsequent save to the same folder succeeds after recovery.
        let next_zip =
            make_stored_zip(&[("sb/bg.png", b"final-bg"), ("sb/frames/f1.png", b"frame-1")]);
        let res =
            save_beatmap_zip_to_folder(root.path(), target.to_str(), "Map", &next_zip).unwrap();
        assert_eq!(res.folder_name, "Map");
        assert_eq!(
            fs::read(target.join("sb").join("bg.png")).unwrap(),
            b"final-bg"
        );
        assert_eq!(
            fs::read(target.join("sb").join("frames").join("f1.png")).unwrap(),
            b"frame-1"
        );
        assert_eq!(fs::read(target.join("notes.txt")).unwrap(), b"keep");
    }

    #[test]
    fn rollback_save_restores_nested_files_after_partial_publish() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("Map");
        fs::create_dir_all(target.join("sb")).unwrap();
        fs::write(target.join("sb").join("bg.png"), b"orig-bg").unwrap();

        let tx = root.path().join(".hsb-save-partial");
        let staged = tx.join("files");
        let orig = tx.join("originals");
        fs::create_dir_all(staged.join("sb").join("sub")).unwrap();
        fs::create_dir_all(orig.join("sb")).unwrap();
        fs::write(staged.join("sb").join("bg.png"), b"new-bg").unwrap();
        fs::write(staged.join("sb").join("sub").join("extra.wav"), b"extra").unwrap();

        let entries = [
            (0, PathBuf::from("sb/bg.png")),
            (1, PathBuf::from("sb/sub/extra.wav")),
        ];
        let journal = pending_save(&target, &staged, "Map", &entries).unwrap();
        fs::write(tx.join(SAVE_JOURNAL), serde_json::to_vec(&journal).unwrap()).unwrap();

        // Simulate partial publish: bg.png backed up & overwritten, sub/extra.wav moved in.
        move_save_file(
            &target.join("sb").join("bg.png"),
            &orig.join("sb").join("bg.png"),
        )
        .unwrap();
        move_save_file(
            &staged.join("sb").join("bg.png"),
            &target.join("sb").join("bg.png"),
        )
        .unwrap();
        fs::create_dir_all(target.join("sb").join("sub")).unwrap();
        move_save_file(
            &staged.join("sb").join("sub").join("extra.wav"),
            &target.join("sb").join("sub").join("extra.wav"),
        )
        .unwrap();

        rollback_save(root.path(), &tx, &journal).unwrap();
        assert_eq!(
            fs::read(target.join("sb").join("bg.png")).unwrap(),
            b"orig-bg"
        );
        assert!(!target.join("sb").join("sub").exists());
    }

    #[test]
    fn cleans_orphaned_committed_and_rolled_back_staging_dirs() {
        let root = tempfile::tempdir().unwrap();
        let committed = root.path().join(".hsb-save-done");
        let rolled = root.path().join(".hsb-save-rolled");
        let active = root.path().join(".hsb-save-active");
        fs::create_dir_all(&committed).unwrap();
        fs::create_dir_all(&rolled).unwrap();
        fs::create_dir_all(&active).unwrap();
        fs::write(committed.join("committed.json"), b"{}").unwrap();
        fs::write(rolled.join("rolled-back.json"), b"{}").unwrap();

        recover_pending_saves(root.path()).unwrap();
        assert!(!committed.exists());
        assert!(!rolled.exists());
        // Fresh active staging dir without pending.json is preserved for in-flight saves.
        assert!(active.exists());
    }

    #[test]
    fn rejects_disallowed_file_extensions_and_space_padded_reserved_names() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let bad_bat = make_stored_zip(&[("payload.bat", b"@echo off")]);
        assert!(save_beatmap_zip_to_folder(&songs, None, "Map", &bad_bat)
            .unwrap_err()
            .contains("不允许保存的文件类型"));

        let bad_no_ext = make_stored_zip(&[("authorized_keys", b"ssh-ed25519 AAA")]);
        assert!(save_beatmap_zip_to_folder(&songs, None, "Map", &bad_no_ext)
            .unwrap_err()
            .contains("不允许保存的文件类型"));

        let bad_con = make_stored_zip(&[("CON .osu", b"osu")]);
        assert!(save_beatmap_zip_to_folder(&songs, None, "Map", &bad_con).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn resolve_target_folder_matches_bound_parent_case_insensitively_on_windows() {
        let root = tempfile::tempdir().unwrap();
        let songs_root = root.path().join("Songs");
        let existing = songs_root.join("My Beatmap");
        fs::create_dir_all(&existing).unwrap();
        let swapped = existing.to_string_lossy().to_uppercase();
        let (folder_name, target) =
            resolve_target_folder(&songs_root, Some(&swapped), "My Beatmap", None).unwrap();
        assert_eq!(folder_name, "MY BEATMAP");
        assert_eq!(normalize_dir_key(&target), normalize_dir_key(&existing));
    }
}
