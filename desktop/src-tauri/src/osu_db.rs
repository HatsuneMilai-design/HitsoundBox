use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::beatmap_index::parser::stable_cache_path;
use crate::beatmap_index::scanner::StableCacheRecord;

const MAX_DATABASE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: u32 = 400_000;
const MAX_STRING_BYTES: u32 = 64 * 1024;
const MAX_RATING_PAIRS: u32 = 32 * 1024;
const CHUNK_BYTES: usize = 256 * 1024;

#[derive(Debug)]
struct InvalidDatabase;

struct Reader {
    file: File,
    end: u64,
    pos: u64,
    buf: Vec<u8>,
    buf_pos: usize,
    buf_len: usize,
}

impl Reader {
    fn new(file: File, end: u64) -> Self {
        Self {
            file,
            end,
            pos: 0,
            buf: vec![0u8; CHUNK_BYTES],
            buf_pos: 0,
            buf_len: 0,
        }
    }

    fn position(&self) -> u64 {
        self.pos
    }

    fn remaining(&self) -> u64 {
        self.end.saturating_sub(self.pos)
    }

    fn buffered(&self) -> usize {
        self.buf_len - self.buf_pos
    }

    fn refill(&mut self, min_bytes: usize) -> Result<(), InvalidDatabase> {
        if self.remaining() < min_bytes as u64 {
            return Err(InvalidDatabase);
        }
        let unread = self.buffered();
        if unread > 0 && self.buf_pos > 0 {
            self.buf.copy_within(self.buf_pos..self.buf_len, 0);
        }
        self.buf_pos = 0;
        self.buf_len = unread;
        while self.buf_len < min_bytes {
            let max_read = (self.buf.len() - self.buf_len)
                .min((self.end - (self.pos + self.buf_len as u64)) as usize);
            if max_read == 0 {
                return Err(InvalidDatabase);
            }
            let got = self
                .file
                .read(&mut self.buf[self.buf_len..self.buf_len + max_read])
                .map_err(|_| InvalidDatabase)?;
            if got == 0 {
                return Err(InvalidDatabase);
            }
            self.buf_len += got;
        }
        Ok(())
    }

    fn read_exact_bytes(&mut self, dst: &mut [u8]) -> Result<(), InvalidDatabase> {
        let mut count = dst.len();
        if (count as u64) > self.remaining() {
            return Err(InvalidDatabase);
        }
        let mut offset = 0usize;
        let from_buf = count.min(self.buffered());
        if from_buf > 0 {
            dst[..from_buf].copy_from_slice(&self.buf[self.buf_pos..self.buf_pos + from_buf]);
            self.buf_pos += from_buf;
            self.pos += from_buf as u64;
            offset += from_buf;
            count -= from_buf;
        }
        if count == 0 {
            return Ok(());
        }
        self.buf_pos = 0;
        self.buf_len = 0;
        while count > 0 {
            let got = self
                .file
                .read(&mut dst[offset..offset + count])
                .map_err(|_| InvalidDatabase)?;
            if got == 0 {
                return Err(InvalidDatabase);
            }
            offset += got;
            self.pos += got as u64;
            count -= got;
        }
        Ok(())
    }

    fn read_u8(&mut self) -> Result<u8, InvalidDatabase> {
        if self.buffered() < 1 {
            self.refill(1)?;
        }
        let v = self.buf[self.buf_pos];
        self.buf_pos += 1;
        self.pos += 1;
        Ok(v)
    }

    fn read_u32(&mut self) -> Result<u32, InvalidDatabase> {
        let mut b = [0u8; 4];
        self.read_exact_bytes(&mut b)?;
        Ok(u32::from_le_bytes(b))
    }

    fn read_u64(&mut self) -> Result<u64, InvalidDatabase> {
        let mut b = [0u8; 8];
        self.read_exact_bytes(&mut b)?;
        Ok(u64::from_le_bytes(b))
    }

    fn skip(&mut self, count: u64) -> Result<(), InvalidDatabase> {
        if count == 0 {
            return Ok(());
        }
        if count > self.remaining() {
            return Err(InvalidDatabase);
        }
        if count <= self.buffered() as u64 {
            self.buf_pos += count as usize;
            self.pos += count;
            return Ok(());
        }
        self.pos += count;
        self.buf_pos = 0;
        self.buf_len = 0;
        self.file
            .seek(SeekFrom::Start(self.pos))
            .map_err(|_| InvalidDatabase)?;
        Ok(())
    }

    fn string_len(&mut self) -> Result<u32, InvalidDatabase> {
        let marker = self.read_u8()?;
        if marker == 0 {
            return Ok(0);
        }
        if marker != 0x0b {
            return Err(InvalidDatabase);
        }
        let mut bytes = 0u32;
        for shift in [0u32, 7, 14] {
            let part = self.read_u8()?;
            bytes |= ((part & 0x7f) as u32) << shift;
            if (part & 0x80) == 0 {
                if bytes <= MAX_STRING_BYTES {
                    return Ok(bytes);
                }
                break;
            }
        }
        Err(InvalidDatabase)
    }

    fn skip_string(&mut self) -> Result<(), InvalidDatabase> {
        let len = self.string_len()?;
        self.skip(len as u64)
    }

    fn read_bytes_vec(&mut self, len: usize, scratch: &mut Vec<u8>) -> Result<(), InvalidDatabase> {
        scratch.clear();
        if len == 0 {
            return Ok(());
        }
        scratch.resize(len, 0);
        self.read_exact_bytes(scratch)
    }

    fn read_utf8_string(&mut self, scratch: &mut Vec<u8>) -> Result<String, InvalidDatabase> {
        let len = self.string_len()? as usize;
        if len == 0 {
            return Ok(String::new());
        }
        self.read_bytes_vec(len, scratch)?;
        Ok(String::from_utf8_lossy(scratch).into_owned())
    }
}

fn decode_md5_hex(bytes: &[u8]) -> Option<[u8; 16]> {
    if bytes.len() != 32 {
        return None;
    }
    let hex_val = |c: u8| -> Option<u8> {
        match c {
            b'0'..=b'9' => Some(c - b'0'),
            b'a'..=b'f' => Some(c - b'a' + 10),
            b'A'..=b'F' => Some(c - b'A' + 10),
            _ => None,
        }
    };
    let mut out = [0u8; 16];
    for i in 0..16 {
        let hi = hex_val(bytes[i * 2])?;
        let lo = hex_val(bytes[i * 2 + 1])?;
        out[i] = (hi << 4) | lo;
    }
    Some(out)
}

fn read_stars(
    reader: &mut Reader,
    legacy_double: bool,
    scratch: &mut Vec<u8>,
) -> Result<Option<f64>, InvalidDatabase> {
    let count = reader.read_u32()?;
    if count > MAX_RATING_PAIRS {
        return Err(InvalidDatabase);
    }
    let stride = if legacy_double { 14usize } else { 10usize };
    let total = (count as usize)
        .checked_mul(stride)
        .ok_or(InvalidDatabase)?;
    reader.read_bytes_vec(total, scratch)?;
    let mut result = None;
    for chunk in scratch.chunks_exact(stride) {
        let expected_type = if legacy_double { 0x0d } else { 0x0c };
        if chunk[0] != 0x08 || chunk[5] != expected_type {
            return Err(InvalidDatabase);
        }
        let mods = u32::from_le_bytes([chunk[1], chunk[2], chunk[3], chunk[4]]);
        if mods != 0 {
            continue;
        }
        let val = if legacy_double {
            f64::from_le_bytes([
                chunk[6], chunk[7], chunk[8], chunk[9], chunk[10], chunk[11], chunk[12], chunk[13],
            ])
        } else {
            f32::from_le_bytes([chunk[6], chunk[7], chunk[8], chunk[9]]) as f64
        };
        if val.is_finite() && val >= 0.0 {
            result = Some(val);
        }
    }
    Ok(result)
}

fn normalize_rank_code(raw: u8) -> u8 {
    match raw {
        1 | 2 | 4 | 5 | 6 | 7 => raw,
        _ => 0,
    }
}

fn read_row(
    reader: &mut Reader,
    version: u32,
    scratch: &mut Vec<u8>,
) -> Result<Option<(String, StableCacheRecord)>, InvalidDatabase> {
    let sized_entry = version < 20191106;
    let byte_difficulty = version < 20140609;
    let size = if sized_entry {
        reader.read_u32()? as u64
    } else {
        0
    };
    let start = reader.position();
    if size > reader.remaining() {
        return Err(InvalidDatabase);
    }

    for _ in 0..7 {
        reader.skip_string()?;
    }

    let md5_len = reader.string_len()? as usize;
    reader.read_bytes_vec(md5_len, scratch)?;
    let md5 = decode_md5_hex(scratch);

    let filename = reader.read_utf8_string(scratch)?;
    let rank = reader.read_u8()?;
    reader.skip(if byte_difficulty { 26 } else { 38 })?;

    let mut stars: [Option<f64>; 4] = [None; 4];
    if !byte_difficulty {
        for slot in &mut stars {
            *slot = read_stars(reader, version < 20250107, scratch)?;
        }
    }
    reader.skip(12)?; // drain, total, preview
    let timing_count = reader.read_u32()? as u64;
    let timing_bytes = timing_count
        .checked_mul(17)
        .and_then(|v| v.checked_add(22))
        .ok_or(InvalidDatabase)?;
    reader.skip(timing_bytes)?;

    let mode = reader.read_u8()? as i32;
    reader.skip_string()?; // source
    reader.skip_string()?; // tags
    reader.skip(2)?; // online offset
    reader.skip_string()?; // title font
    let played = reader.read_u8()? == 0;
    let _ticks = reader.read_u64()?;
    reader.skip(1)?; // osz2
    let folder = reader.read_utf8_string(scratch)?;
    reader.skip(if byte_difficulty { 20 } else { 18 })?;

    if sized_entry && reader.position().saturating_sub(start) != size {
        return Err(InvalidDatabase);
    }

    let Some(md5_bytes) = md5 else {
        return Ok(None);
    };
    if !(0..4).contains(&mode) || filename.contains('/') || filename.contains('\\') {
        return Ok(None);
    }

    let rel_raw = if folder.is_empty() {
        filename
    } else {
        format!("{folder}/{filename}")
    };
    let rel_key = stable_cache_path(&rel_raw);
    if rel_key.is_empty() {
        return Ok(None);
    }

    Ok(Some((
        rel_key,
        StableCacheRecord {
            md5: md5_bytes,
            mode,
            stars: stars[mode as usize],
            status_code: normalize_rank_code(rank),
            played,
        },
    )))
}

/// Compute a lightweight fingerprint (`"<len>:<mtime_ms>"`) of the adjacent `osu!.db` file
/// without opening or parsing it, or `"none"` if absent/invalid. Used by warm scans to skip
/// re-parsing `osu!.db` when nothing changed.
fn is_symlink_or_reparse_meta(meta: &fs::Metadata) -> bool {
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

pub fn stable_cache_fingerprint(songs_root: &Path) -> String {
    let Some(dir_name) = songs_root.file_name().and_then(|n| n.to_str()) else {
        return "none".to_string();
    };
    if !dir_name.eq_ignore_ascii_case("Songs") || !songs_root.is_dir() {
        return "none".to_string();
    }
    let Some(parent) = songs_root.parent() else {
        return "none".to_string();
    };
    let db_path = parent.join("osu!.db");
    let Ok(meta) = fs::symlink_metadata(&db_path) else {
        return "none".to_string();
    };
    if !meta.is_file() || is_symlink_or_reparse_meta(&meta) || meta.len() > MAX_DATABASE_BYTES {
        return "none".to_string();
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    format!("{}:{}", meta.len(), mtime_ms)
}

/// Read osu!stable `osu!.db` adjacent to a `Songs` folder into a lookup map keyed by `stable_cache_path`.
/// Fails closed to an empty map if the database is missing, untrusted, or corrupted.
pub fn read_stable_beatmap_cache<F>(
    songs_root: &Path,
    mut is_cancelled: F,
) -> HashMap<String, StableCacheRecord>
where
    F: FnMut() -> bool,
{
    let Some(dir_name) = songs_root.file_name().and_then(|n| n.to_str()) else {
        return HashMap::new();
    };
    if !dir_name.eq_ignore_ascii_case("Songs") || !songs_root.is_dir() || is_cancelled() {
        return HashMap::new();
    }
    let Some(parent) = songs_root.parent() else {
        return HashMap::new();
    };
    let db_path = parent.join("osu!.db");
    let Ok(meta) = fs::symlink_metadata(&db_path) else {
        return HashMap::new();
    };
    if !meta.is_file() || is_symlink_or_reparse_meta(&meta) || meta.len() > MAX_DATABASE_BYTES {
        return HashMap::new();
    }
    let Ok(file) = File::open(&db_path) else {
        return HashMap::new();
    };

    let mut reader = Reader::new(file, meta.len());
    let parse_res = (|| -> Result<HashMap<String, StableCacheRecord>, InvalidDatabase> {
        let version = reader.read_u32()?;
        if !(20070101..=20991231).contains(&version) {
            return Err(InvalidDatabase);
        }
        reader.skip(13)?; // folder count, account unlocked, unlock date
        reader.skip_string()?; // player name
        let count = reader.read_u32()?;
        if count > MAX_ENTRIES || reader.remaining() < (count as u64) * 64 + 4 {
            return Err(InvalidDatabase);
        }

        let mut records = HashMap::with_capacity((count as usize).min(65536));
        let mut ambiguous: HashSet<String> = HashSet::new();
        let mut scratch = Vec::with_capacity(512);

        for i in 0..count {
            if (i & 255) == 0 && is_cancelled() {
                return Ok(HashMap::new());
            }
            if let Some((path, rec)) = read_row(&mut reader, version, &mut scratch)? {
                if ambiguous.contains(&path) {
                    continue;
                }
                match records.entry(path) {
                    std::collections::hash_map::Entry::Occupied(entry) => {
                        let dup_key = entry.key().clone();
                        entry.remove();
                        ambiguous.insert(dup_key);
                    }
                    std::collections::hash_map::Entry::Vacant(entry) => {
                        entry.insert(rec);
                    }
                }
            }
        }
        Ok(records)
    })();

    parse_res.unwrap_or_default()
}

fn path_to_slash(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn push_unique_dir(installs: &mut Vec<PathBuf>, dir: PathBuf) {
    let key = |p: &Path| path_to_slash(p).trim_end_matches('/').to_lowercase();
    let wanted = key(&dir);
    if !installs.iter().any(|p| key(p) == wanted) {
        installs.push(dir);
    }
}

fn push_from_command(installs: &mut Vec<PathBuf>, cmd: &str) {
    if let Some(exe) = extract_exe_from_command(cmd) {
        let p = PathBuf::from(exe);
        if p.is_file() {
            if let Some(dir) = p.parent() {
                push_unique_dir(installs, dir.to_path_buf());
            }
        }
    }
}

/// Collect osu! install directories from the Windows registry: modern `osustable.*` file/URI
/// handlers first (osu!stable wins over osu!lazer), then legacy ProgIDs, extension indirection and
/// Uninstall keys.
#[cfg(windows)]
fn windows_registry_installations(installs: &mut Vec<PathBuf>) {
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    fn read_reg_string(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        let key: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
        let name: Option<Vec<u16>> = value_name.map(|n| n.encode_utf16().chain(Some(0)).collect());
        let name_ptr = name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr());
        // RegGetValueW expands REG_EXPAND_SZ and checks the returned type and terminator.
        let mut buf = [0u16; 8192];
        let mut bytes = std::mem::size_of_val(&buf) as u32;
        let status = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name_ptr,
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if status != 0 {
            return None;
        }
        let value = buf.get(..bytes as usize / 2)?;
        Some(String::from_utf16_lossy(
            value.strip_suffix(&[0]).unwrap_or(value),
        ))
    }

    let command_progids = [
        "osustable.File.osz",
        "osustable.Uri.osu",
        "osustable.File.osk",
        "osustable.File.osr",
        "osu!",
        "osu",
        "osu.File.osz",
        "osu.Uri.osu",
    ];
    for progid in command_progids {
        for (root, prefix) in [
            (HKEY_CURRENT_USER, "Software\\Classes\\"),
            (HKEY_CLASSES_ROOT, ""),
        ] {
            let subkey = format!("{prefix}{progid}\\shell\\open\\command");
            if let Some(cmd) = read_reg_string(root, &subkey, None) {
                push_from_command(installs, &cmd);
            }
        }
    }

    for ext in [".osz", ".osk"] {
        for (root, prefix) in [
            (HKEY_CURRENT_USER, "Software\\Classes\\"),
            (HKEY_CLASSES_ROOT, ""),
        ] {
            let Some(progid) = read_reg_string(root, &format!("{prefix}{ext}"), None) else {
                continue;
            };
            let progid = progid.trim();
            if progid.is_empty()
                || progid.contains('\\')
                || progid.contains('/')
                || progid.contains("..")
            {
                continue;
            }
            for (cmd_root, cmd_prefix) in [
                (HKEY_CURRENT_USER, "Software\\Classes\\"),
                (HKEY_CLASSES_ROOT, ""),
            ] {
                let subkey = format!("{cmd_prefix}{progid}\\shell\\open\\command");
                if let Some(cmd) = read_reg_string(cmd_root, &subkey, None) {
                    push_from_command(installs, &cmd);
                }
            }
        }
    }

    let uninstall_keys = [
        (
            HKEY_CURRENT_USER,
            "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\osu!",
        ),
        (
            HKEY_LOCAL_MACHINE,
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\osu!",
        ),
        (
            HKEY_LOCAL_MACHINE,
            "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\osu!",
        ),
    ];
    for (root, subkey) in uninstall_keys {
        if let Some(location) = read_reg_string(root, subkey, Some("InstallLocation")) {
            let dir = PathBuf::from(location.trim().trim_matches('"'));
            if dir.is_dir() {
                push_unique_dir(installs, dir);
            }
        }
        if let Some(icon) = read_reg_string(root, subkey, Some("DisplayIcon")) {
            push_from_command(installs, &icon);
        }
    }
}

/// Detect installed osu!stable installation directories from Windows registry and %LOCALAPPDATA%\osu!.
pub fn detect_osu_installations() -> Vec<PathBuf> {
    let mut installs: Vec<PathBuf> = Vec::new();

    #[cfg(windows)]
    windows_registry_installations(&mut installs);

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let candidate = PathBuf::from(local_app_data).join("osu!");
        if candidate.is_dir() {
            push_unique_dir(&mut installs, candidate);
        }
    }

    installs
}

fn extract_exe_from_command(cmd: &str) -> Option<&str> {
    let trimmed = cmd.trim_start();
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        return Some(&rest[..end]);
    }
    let lower = trimmed.to_ascii_lowercase();
    let idx = lower.find(".exe")?;
    Some(&trimmed[..idx + 4])
}

/// Extract the `BeatmapDirectory` value from the contents of an `osu!.<user>.cfg` file.
fn parse_beatmap_directory_from_cfg(content: &str) -> Option<String> {
    for line in content.lines() {
        let line = line.trim().trim_start_matches('\u{FEFF}');
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if !key.trim().eq_ignore_ascii_case("BeatmapDirectory") {
            continue;
        }
        let value = value.trim().trim_matches('"').trim();
        if value.is_empty() {
            return None;
        }
        return Some(value.to_string());
    }
    None
}

const MAX_CFG_BYTES: u64 = 512 * 1024;
const MAX_CFG_FILES: usize = 16;

/// Resolve a custom `BeatmapDirectory` configured in any `osu!.<user>.cfg` inside an install.
fn configured_beatmap_directory(install_dir: &Path) -> Option<PathBuf> {
    let mut cfgs: Vec<PathBuf> = Vec::new();
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default();
    if !user.is_empty() && !user.contains('/') && !user.contains('\\') {
        cfgs.push(install_dir.join(format!("osu!.{user}.cfg")));
    }

    let mut scanned: Vec<PathBuf> = fs::read_dir(install_dir)
        .map(|rd| {
            rd.flatten()
                .filter(|entry| {
                    let name = entry.file_name().to_string_lossy().to_lowercase();
                    name.starts_with("osu!.") && name.ends_with(".cfg") && name != "osu!.cfg"
                })
                .map(|entry| entry.path())
                .collect()
        })
        .unwrap_or_default();
    scanned.sort_by_key(|p| p.to_string_lossy().to_lowercase());
    scanned.truncate(MAX_CFG_FILES);
    for p in scanned {
        let lower = p.to_string_lossy().to_lowercase();
        if !cfgs
            .iter()
            .any(|c| c.to_string_lossy().to_lowercase() == lower)
        {
            cfgs.push(p);
        }
    }

    for cfg in cfgs {
        let Ok(meta) = fs::symlink_metadata(&cfg) else {
            continue;
        };
        if !meta.is_file() || is_symlink_or_reparse_meta(&meta) || meta.len() > MAX_CFG_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(&cfg) else {
            continue;
        };
        let Some(value) = parse_beatmap_directory_from_cfg(&String::from_utf8_lossy(&bytes)) else {
            continue;
        };
        let raw = Path::new(&value);
        let candidate = if raw.is_absolute() {
            raw.to_path_buf()
        } else {
            install_dir.join(raw)
        };
        if candidate.is_dir() && candidate.parent().is_some() {
            return Some(candidate);
        }
    }
    None
}

fn resolve_songs_folder_from_installs(installs: &[PathBuf]) -> Option<String> {
    for dir in installs {
        if let Some(custom) = configured_beatmap_directory(dir) {
            return Some(path_to_slash(&custom));
        }
        let songs = dir.join("Songs");
        if songs.is_dir() {
            return Some(path_to_slash(&songs));
        }
    }
    None
}

fn build_install_candidates(skins_folder_hint: &str, detected: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut installs: Vec<PathBuf> = Vec::new();
    let trimmed = skins_folder_hint.trim();
    if !trimmed.is_empty() {
        if let Some(parent) = Path::new(trimmed).parent() {
            push_unique_dir(&mut installs, parent.to_path_buf());
        }
    }
    for dir in detected {
        push_unique_dir(&mut installs, dir);
    }
    installs
}

/// Detect the osu! Songs folder: the parent install of an already-configured Skins folder is tried
/// first, then every detected installation (honouring a custom `BeatmapDirectory`).
pub fn suggested_local_songs_folder(skins_folder_hint: &str) -> Option<String> {
    let installs = build_install_candidates(skins_folder_hint, detect_osu_installations());
    resolve_songs_folder_from_installs(&installs)
}

/// Detect default osu! Songs folder if present on disk.
#[allow(dead_code)]
pub fn detect_osu_songs_folder() -> Option<String> {
    suggested_local_songs_folder("")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_exe_from_quoted_and_unquoted_registry_commands() {
        assert_eq!(
            extract_exe_from_command(r#"  "C:\Users\me\AppData\Local\osu!\osu!.exe" "%1""#),
            Some(r"C:\Users\me\AppData\Local\osu!\osu!.exe")
        );
        assert_eq!(
            extract_exe_from_command(r"D:\Games\osu!\osu!.exe %1"),
            Some(r"D:\Games\osu!\osu!.exe")
        );
        assert_eq!(extract_exe_from_command("invalid command"), None);
    }

    #[test]
    fn fails_closed_when_database_missing_or_corrupt() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        fs::create_dir_all(&songs).unwrap();
        assert!(read_stable_beatmap_cache(&songs, || false).is_empty());

        fs::write(tmp.path().join("osu!.db"), b"not-a-valid-db").unwrap();
        assert!(read_stable_beatmap_cache(&songs, || false).is_empty());
    }

    #[test]
    fn parses_beatmap_directory_from_cfg() {
        assert_eq!(
            parse_beatmap_directory_from_cfg("# c\r\nFoo = 1\r\nBeatmapDirectory = Songs\r\n"),
            Some("Songs".to_string())
        );
        assert_eq!(
            parse_beatmap_directory_from_cfg("beatmapdirectory=\"D:\\Maps\""),
            Some("D:\\Maps".to_string())
        );
        assert_eq!(
            parse_beatmap_directory_from_cfg("# BeatmapDirectory = X\nOther = 1"),
            None
        );
        assert_eq!(
            parse_beatmap_directory_from_cfg("BeatmapDirectory = "),
            None
        );
    }

    #[test]
    fn resolves_default_and_custom_beatmap_directory_from_installs() {
        let tmp = tempfile::tempdir().unwrap();
        let inst = tmp.path().join("osu!");
        let custom = tmp.path().join("Maps");
        fs::create_dir_all(inst.join("Songs")).unwrap();
        fs::create_dir_all(&custom).unwrap();
        let installs = vec![inst.clone()];

        assert_eq!(
            resolve_songs_folder_from_installs(&installs),
            Some(path_to_slash(&inst.join("Songs")))
        );

        fs::write(
            inst.join("osu!.tester.cfg"),
            format!("BeatmapDirectory = {}\r\n", custom.display()),
        )
        .unwrap();
        assert_eq!(
            resolve_songs_folder_from_installs(&installs),
            Some(path_to_slash(&custom))
        );

        fs::write(
            inst.join("osu!.tester.cfg"),
            format!(
                "BeatmapDirectory = {}\r\n",
                tmp.path().join("missing").display()
            ),
        )
        .unwrap();
        assert_eq!(
            resolve_songs_folder_from_installs(&installs),
            Some(path_to_slash(&inst.join("Songs")))
        );

        fs::remove_dir_all(inst.join("Songs")).unwrap();
        fs::write(
            inst.join("osu!.tester.cfg"),
            "BeatmapDirectory = Relative\r\n",
        )
        .unwrap();
        assert_eq!(resolve_songs_folder_from_installs(&installs), None);
        fs::create_dir_all(inst.join("Relative")).unwrap();
        assert_eq!(
            resolve_songs_folder_from_installs(&installs),
            Some(path_to_slash(&inst.join("Relative")))
        );
    }

    #[test]
    fn derives_songs_folder_from_skins_hint() {
        let tmp = tempfile::tempdir().unwrap();
        let inst = tmp.path().join("osu!");
        fs::create_dir_all(inst.join("Songs")).unwrap();
        let hint = format!("{}/Skins", path_to_slash(&inst));
        let installs = build_install_candidates(&hint, Vec::new());
        assert_eq!(
            resolve_songs_folder_from_installs(&installs),
            Some(path_to_slash(&inst.join("Songs")))
        );
        assert!(build_install_candidates("", Vec::new()).is_empty());
    }
}
