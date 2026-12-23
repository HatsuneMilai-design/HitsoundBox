use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const MAX_OSU_BYTES: u64 = 32 * 1024 * 1024;
const MAX_LOCAL_FILE_BYTES: u64 = 128 * 1024 * 1024;
// Must match OSZ_DECODE_BUDGET.maxInputBytes in the desktop editor.
const MAX_SIDECAR_FILE_BYTES: u64 = MAX_LOCAL_FILE_BYTES;
const MAX_SIDECAR_TOTAL_BYTES: u64 = MAX_LOCAL_FILE_BYTES;
const MAX_SIDECAR_FILES: usize = 5000;
const MAX_DIR_ENUMERATED: usize = 50_000;
const MAX_DIR_DEPTH: usize = 16;
const MAX_SIBLING_OSU_FILES: usize = 64;

// ZIP headers and the central directory also consume the editor input budget.
struct LimitedArchive {
    inner: Cursor<Vec<u8>>,
    limit: u64,
}
impl Write for LimitedArchive {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        if self.inner.position().saturating_add(b.len() as u64) > self.limit {
            return Err(std::io::Error::other(
                "生成的 .osz 超过编辑器 128 MiB 导入上限",
            ));
        }
        self.inner.write(b)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}
impl Seek for LimitedArchive {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        self.inner.seek(pos)
    }
}

fn named_hitsound_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:(?:normal|soft|drum)-)?(?:hitnormal|hitwhistle|hitfinish|hitclap|slidertick|sliderslide|sliderwhistle)(?:[2-9]|[1-9][0-9]+)?\.(?:wav|ogg|mp3)$").unwrap()
    })
}

fn quoted_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""([^"]+)""#).unwrap())
}

fn is_symlink_or_reparse(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return true;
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

fn canonical_norm(path: &Path) -> Option<String> {
    let canon = fs::canonicalize(path).ok()?;
    let mut s = canon.to_string_lossy().replace('\\', "/");
    if let Some(stripped) = s.strip_prefix("//?/") {
        s = stripped.to_string();
    }
    Some(s)
}

fn is_safe_archive_rel_path(name: &str) -> bool {
    if name.is_empty() || name.starts_with('/') || name.contains(':') || name.contains('\\') {
        return false;
    }
    if name
        .chars()
        .any(|c| (c as u32) < 0x20 || (c as u32) == 0x7f)
    {
        return false;
    }
    for seg in name.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return false;
        }
    }
    true
}

/// Extract `[General] AudioFilename` normalized with forward slashes (empty if missing).
fn extract_osu_audio_filename(text: &str) -> String {
    let mut section = "";
    for raw_line in text.lines() {
        let line = raw_line.trim_start_matches('\u{FEFF}').trim();
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = &line[1..line.len() - 1];
            continue;
        }
        if section == "General" {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("AudioFilename") {
                    return v.trim().replace('\\', "/");
                }
            }
        }
    }
    String::new()
}

/// Extract referenced audio/background/video/custom-hitsound/storyboard filenames from raw `.osu` text.
fn extract_osu_references(text: &str) -> Vec<String> {
    let mut refs = Vec::new();
    let mut section = "";

    for raw_line in text.lines() {
        let line = raw_line.trim_start_matches('\u{FEFF}').trim();
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = &line[1..line.len() - 1];
            continue;
        }
        match section {
            "General" => {
                if let Some((k, v)) = line.split_once(':') {
                    if k.trim().eq_ignore_ascii_case("AudioFilename") {
                        let name = v.trim();
                        if !name.is_empty() {
                            refs.push(name.replace('\\', "/"));
                        }
                    }
                }
            }
            "Events" => {
                let mut found_quoted = false;
                for cap in quoted_re().captures_iter(line) {
                    if let Some(m) = cap.get(1) {
                        let s = m.as_str().trim().replace('\\', "/");
                        if !s.is_empty() {
                            refs.push(s);
                            found_quoted = true;
                        }
                    }
                }
                // Also support legacy unquoted Background/Video/Sample event filenames:
                // 0,0,bg.jpg,0,0 | Video,0,vid.mp4 | Sample,1000,0,fx.wav,80 | 5,1000,0,fx.wav,80
                if !found_quoted {
                    let parts: Vec<&str> = line.split(',').collect();
                    let kind = parts.first().map(|s| s.trim()).unwrap_or("");
                    let candidate = if kind == "0"
                        || kind.eq_ignore_ascii_case("Background")
                        || kind == "1"
                        || kind.eq_ignore_ascii_case("Video")
                    {
                        parts.get(2).copied()
                    } else if kind == "5" || kind.eq_ignore_ascii_case("Sample") {
                        parts.get(3).copied()
                    } else {
                        None
                    };
                    if let Some(raw) = candidate {
                        let clean = raw.trim().trim_matches('"').replace('\\', "/");
                        if !clean.is_empty() {
                            refs.push(clean);
                        }
                    }
                }
            }
            "HitObjects" => {
                let parts: Vec<&str> = line.split(',').collect();
                if parts.len() >= 6 {
                    let obj_type: u32 = parts[3].trim().parse().unwrap_or(0);
                    let is_slider = (obj_type & 2) != 0;
                    let is_spinner = (obj_type & 8) != 0;
                    let is_hold = (obj_type & 128) != 0;
                    // Circle:  x,y,time,type,hitSound[,hitSample] (parts[5], field 4)
                    // Spinner: x,y,time,type,hitSound,endTime[,hitSample] (parts[6], field 4)
                    // Slider:  x,y,time,type,hitSound,curve,slides,length[,edgeSounds,edgeSets,hitSample] (parts[10], field 4)
                    // Hold:    x,y,time,type,hitSound,endTime:normalSet:additionSet:index:volume:filename (parts[5], field 5)
                    let (sample_field, name_idx) = if is_slider {
                        (parts.get(10).copied(), 4usize)
                    } else if is_hold {
                        (parts.get(5).copied(), 5usize)
                    } else if is_spinner {
                        (parts.get(6).copied(), 4usize)
                    } else {
                        (parts.get(5).copied(), 4usize)
                    };
                    if let Some(sf) = sample_field {
                        let fields: Vec<&str> = sf.split(':').collect();
                        if let Some(fname) = fields.get(name_idx) {
                            let clean = fname.trim().replace('\\', "/");
                            if !clean.is_empty() {
                                refs.push(clean);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    refs
}

fn collect_named_samples_recursive(
    root: &Path,
    cur: &Path,
    depth: usize,
    enumerated: &mut usize,
    out: &mut Vec<String>,
) -> Result<(), String> {
    if depth > MAX_DIR_DEPTH {
        return Ok(());
    }
    let Ok(rd) = fs::read_dir(cur) else {
        return Ok(());
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if is_symlink_or_reparse(&p) {
            continue;
        }
        *enumerated += 1;
        if *enumerated > MAX_DIR_ENUMERATED {
            return Err("谱面所在目录文件过多，请使用 .osz 归档导入".to_string());
        }
        if p.is_dir() {
            collect_named_samples_recursive(root, &p, depth + 1, enumerated, out)?;
        } else if p.is_file() {
            let fname = entry.file_name().to_string_lossy().into_owned();
            if named_hitsound_re().is_match(&fname) {
                if let Ok(rel) = p.strip_prefix(root) {
                    out.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn is_beatmap_audio(path: &Path) -> bool {
    ["wav", "mp3", "ogg", "flac"].iter().any(|ext| {
        path.extension()
            .is_some_and(|s| s.eq_ignore_ascii_case(ext))
    })
}

pub fn is_allowed_beatmap_media_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("jpg" | "jpeg" | "png" | "webp" | "bmp" | "gif")
    ) || is_beatmap_audio(path)
}

fn is_allowed_sidecar_path(name: &str) -> bool {
    matches!(
        Path::new(name)
            .extension()
            .and_then(|s| s.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some(
            "jpg"
                | "jpeg"
                | "png"
                | "webp"
                | "bmp"
                | "gif"
                | "wav"
                | "mp3"
                | "ogg"
                | "flac"
                | "osb"
        )
    )
}

fn read_file_bounded(path: &Path, max_bytes: u64, err_msg: &str) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|e| format!("打开本地文件失败：{e}"))?;
    let mut bytes = Vec::new();
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取本地文件失败：{e}"))?;
    if bytes.len() as u64 > max_bytes {
        return Err(err_msg.to_string());
    }
    Ok(bytes)
}

/// Read a bounded local file (`.osz` / `.osu` / `.osk` / audio) from disk.
pub fn read_bounded_local_file(path: &Path) -> Result<(String, Vec<u8>), String> {
    if !path.is_file() || is_symlink_or_reparse(path) {
        return Err("文件不存在或无法读取".to_string());
    }
    let meta = fs::metadata(path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    if meta.len() > MAX_LOCAL_FILE_BYTES {
        return Err("文件超过 128 MiB 大小限制".to_string());
    }
    let bytes = read_file_bounded(path, MAX_LOCAL_FILE_BYTES, "文件超过 128 MiB 大小限制")?;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file.bin")
        .to_string();
    Ok((file_name, bytes))
}

/// Package a loose `.osu` file together with sibling difficulties sharing the same `AudioFilename`,
/// plus referenced audio, backgrounds, video, storyboard, custom hitsound and standard named hitsound
/// sidecars into an in-memory `.osz` (Stored ZIP). Returns `(archive_name, zip_bytes, primary_osu_name)`.
pub fn pack_local_osu_as_osz(osu_path: &Path) -> Result<(String, Vec<u8>, String), String> {
    Ok(pack_local_osu_with_audio(osu_path)?.archive)
}

pub(crate) type OsuDigests = HashMap<String, [u8; 32]>;

pub(crate) struct PackedBeatmap {
    pub archive: (String, Vec<u8>, String),
    pub audio: Option<PathBuf>,
    pub original_osu_digests: OsuDigests,
}

pub(crate) fn pack_local_osu_with_audio(osu_path: &Path) -> Result<PackedBeatmap, String> {
    pack_local_osu_as_osz_with_limit(osu_path, MAX_SIDECAR_FILES)
}

fn pack_local_osu_as_osz_with_limit(
    osu_path: &Path,
    max_entries: usize,
) -> Result<PackedBeatmap, String> {
    if !osu_path.is_file() || is_symlink_or_reparse(osu_path) {
        return Err("谱面文件不存在".to_string());
    }
    let meta = fs::metadata(osu_path).map_err(|e| format!("读取谱面文件信息失败：{e}"))?;
    if meta.len() > MAX_OSU_BYTES {
        return Err("谱面文件超过 32 MiB 限制".to_string());
    }
    let osu_bytes = read_file_bounded(osu_path, MAX_OSU_BYTES, "谱面文件超过 32 MiB 限制")?;
    let osu_name = osu_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无效的谱面文件名".to_string())?
        .to_string();
    let stem = osu_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("beatmap");
    let archive_name = format!("{stem}.osz");

    let folder = osu_path
        .parent()
        .ok_or_else(|| "无法解析谱面所在目录".to_string())?;
    let base_canon = canonical_norm(folder).ok_or_else(|| "无法规范化谱面目录".to_string())?;
    let base_prefix = format!("{}/", base_canon.trim_end_matches('/').to_lowercase());

    let osu_text = String::from_utf8_lossy(&osu_bytes);
    let primary_audio = extract_osu_audio_filename(&osu_text).to_lowercase();
    let mut names = extract_osu_references(&osu_text);

    // 扫描同目录内共用同一音频文件的兄弟难度 .osu，一起打包进 .osz 以支持编辑器与直播切难度。
    let mut map_budget_used = osu_bytes.len() as u64;
    let mut sibling_osus: Vec<(String, Vec<u8>)> = Vec::new();
    if !primary_audio.is_empty() {
        if let Ok(rd) = fs::read_dir(folder) {
            let mut candidates: Vec<PathBuf> = rd
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.extension()
                        .and_then(|s| s.to_str())
                        .map(|e| e.eq_ignore_ascii_case("osu"))
                        .unwrap_or(false)
                })
                .collect();
            candidates.sort();
            for cand in candidates {
                if sibling_osus.len() >= MAX_SIBLING_OSU_FILES {
                    break;
                }
                let Some(cand_name) = cand.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                if cand_name.eq_ignore_ascii_case(&osu_name) || !is_safe_archive_rel_path(cand_name)
                {
                    continue;
                }
                if !cand.is_file() || is_symlink_or_reparse(&cand) {
                    continue;
                }
                let Some(canon) = canonical_norm(&cand) else {
                    continue;
                };
                if !canon.to_lowercase().starts_with(&base_prefix) {
                    continue;
                }
                let Ok(m) = fs::metadata(&cand) else {
                    continue;
                };
                if m.len() > MAX_OSU_BYTES {
                    continue;
                }
                let Ok(bytes) = read_file_bounded(&cand, MAX_OSU_BYTES, "谱面文件超过 32 MiB 限制")
                else {
                    continue;
                };
                let text = String::from_utf8_lossy(&bytes);
                if extract_osu_audio_filename(&text).to_lowercase() != primary_audio {
                    continue;
                }
                map_budget_used = map_budget_used.saturating_add(bytes.len() as u64);
                if map_budget_used > MAX_SIDECAR_TOTAL_BYTES {
                    return Err("谱面及附件超过编辑器 128 MiB 导入上限".into());
                }
                names.extend(extract_osu_references(&text));
                sibling_osus.push((cand_name.to_string(), bytes));
            }
        }
    }

    let mut enumerated = 0usize;
    collect_named_samples_recursive(folder, folder, 0, &mut enumerated, &mut names)?;

    let mut unique = HashSet::new();
    let mut entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut sidecars: BTreeMap<String, PathBuf> = BTreeMap::new();
    let mut total_bytes: u64 = osu_bytes.len() as u64;

    unique.insert(osu_name.to_lowercase());
    entries.insert(osu_name.clone(), osu_bytes);
    for (sib_name, sib_bytes) in sibling_osus {
        let len = sib_bytes.len() as u64;
        if total_bytes.saturating_add(len) > MAX_SIDECAR_TOTAL_BYTES
            || entries.len() + sidecars.len() >= max_entries
        {
            return Err("谱面超过编辑器容量或条目数上限".into());
        }
        if unique.insert(sib_name.to_lowercase()) {
            total_bytes = total_bytes.saturating_add(len);
            entries.insert(sib_name, sib_bytes);
        }
    }

    // Hash exactly the difficulties being imported, before adding sidecars.
    let original_osu_digests = entries
        .iter()
        .map(|(name, bytes)| (name.to_lowercase(), Sha256::digest(bytes).into()))
        .collect();
    let map_bytes = total_bytes;
    for raw_name in names {
        let name = raw_name.replace('\\', "/");
        if !is_safe_archive_rel_path(&name)
            || !is_allowed_sidecar_path(&name)
            || !unique.insert(name.to_lowercase())
        {
            continue;
        }
        let full = folder.join(&name);
        if !full.is_file() || is_symlink_or_reparse(&full) {
            continue;
        }
        let Some(canon) = canonical_norm(&full) else {
            continue;
        };
        if !canon.to_lowercase().starts_with(&base_prefix) {
            continue;
        }
        let Ok(m) = fs::metadata(&full) else {
            continue;
        };
        if m.len() > MAX_SIDECAR_FILE_BYTES
            || total_bytes.saturating_add(m.len()) > MAX_SIDECAR_TOTAL_BYTES
            || entries.len() + sidecars.len() >= max_entries
        {
            return Err("谱面及附件超过编辑器 128 MiB 或 5000 条目导入上限".into());
        }
        total_bytes = total_bytes.saturating_add(m.len());
        sidecars.insert(name, full);
    }

    let mut zip_buf = LimitedArchive {
        inner: Cursor::new(Vec::new()),
        limit: MAX_SIDECAR_TOTAL_BYTES,
    };
    let mut audio = None;
    {
        let mut writer = ZipWriter::new(&mut zip_buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (rel, data) in entries {
            writer
                .start_file(rel, opts)
                .map_err(|e| format!("打包 .osz 失败：{e}"))?;
            writer
                .write_all(&data)
                .map_err(|e| format!("写入 .osz 失败：{e}"))?;
        }
        let mut written = map_bytes;
        for (rel, path) in sidecars {
            if rel.to_lowercase() == primary_audio {
                audio = crate::timing_anlyz::canonical_local(&path).ok();
            }
            let file = fs::File::open(&path).map_err(|e| format!("打开谱面资源文件失败：{e}"))?;
            let remaining = MAX_SIDECAR_TOTAL_BYTES
                .saturating_sub(written)
                .min(MAX_SIDECAR_FILE_BYTES);
            writer
                .start_file(rel, opts)
                .map_err(|e| format!("打包 .osz 失败：{e}"))?;
            let copied = std::io::copy(&mut file.take(remaining.saturating_add(1)), &mut writer)
                .map_err(|e| format!("复制谱面资源到 .osz 失败：{e}"))?;
            if copied > remaining {
                return Err("谱面资源超过单文件或打包总大小限制".into());
            }
            written += copied;
        }
        writer
            .finish()
            .map_err(|e| format!("完成 .osz 归档失败：{e}"))?;
    }

    Ok(PackedBeatmap {
        archive: (archive_name, zip_buf.inner.into_inner(), osu_name),
        audio,
        original_osu_digests,
    })
}

/// Compute the canonical lowercase prefix (`"<canon_root>/"`) for a Songs folder once so
/// high-concurrency media requests avoid calling `fs::canonicalize(songs_root)` repeatedly.
pub fn canonical_songs_prefix(songs_root: &str) -> Option<String> {
    let trimmed = songs_root.trim();
    if trimmed.is_empty() {
        return None;
    }
    let root_canon = canonical_norm(Path::new(trimmed))?;
    Some(format!(
        "{}/",
        root_canon.trim_end_matches('/').to_lowercase()
    ))
}

fn has_disallowed_colon(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b':' {
            #[cfg(windows)]
            if idx == 1 && bytes[0].is_ascii_alphabetic() {
                continue;
            }
            return true;
        }
    }
    false
}

/// Resolve a media file against a pre-canonicalized Songs prefix (strictly confined inside Songs).
pub fn resolve_local_beatmap_media_with_prefix(
    songs_prefix: &str,
    requested_path: &str,
) -> Option<PathBuf> {
    let clean_req = requested_path.trim();
    if songs_prefix.is_empty() || clean_req.is_empty() || has_disallowed_colon(clean_req) {
        return None;
    }
    let target = PathBuf::from(requested_path);
    if !target.is_file()
        || is_symlink_or_reparse(&target)
        || !is_allowed_beatmap_media_path(&target)
    {
        return None;
    }
    let target_canon = fs::canonicalize(&target).ok()?;
    let mut target_norm = target_canon.to_string_lossy().replace('\\', "/");
    if let Some(stripped) = target_norm.strip_prefix("//?/") {
        target_norm = stripped.to_string();
    }
    if !target_norm.to_lowercase().starts_with(songs_prefix) {
        return None;
    }
    Some(target_canon)
}

/// Safely resolve a media file (cover background or audio preview) strictly inside the configured Songs root.
pub fn resolve_local_beatmap_media(songs_root: &str, requested_path: &str) -> Option<PathBuf> {
    let prefix = canonical_songs_prefix(songs_root)?;
    resolve_local_beatmap_media_with_prefix(&prefix, requested_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archive_headers_count_towards_the_editor_budget() {
        let mut capped = LimitedArchive {
            inner: Cursor::new(vec![]),
            limit: 64,
        };
        {
            let mut zip = ZipWriter::new(&mut capped);
            zip.start_file(
                "a.osu",
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
            zip.write_all(b"test").unwrap();
            assert!(zip.finish().is_err());
        }
        assert!(capped.inner.get_ref().len() <= 64);
    }

    #[test]
    fn entry_budget_counts_both_difficulties_and_sidecars() {
        let tmp = tempfile::tempdir().unwrap();
        let osu = tmp.path().join("test.osu");
        fs::write(&osu,"osu file format v14\n[General]\nAudioFilename: audio.wav\n[Events]\n0,0,\"bg.jpg\",0,0\n").unwrap();
        fs::write(tmp.path().join("audio.wav"), b"audio").unwrap();
        fs::write(tmp.path().join("bg.jpg"), b"image").unwrap();
        assert!(pack_local_osu_as_osz_with_limit(&osu, 2).is_err());
        assert!(pack_local_osu_as_osz_with_limit(&osu, 3).is_ok());
    }

    #[test]
    fn oversized_audio_is_rejected_before_it_is_read() {
        let tmp = tempfile::tempdir().unwrap();
        let osu = tmp.path().join("A.osu");
        std::fs::write(
            &osu,
            "osu file format v14\n[General]\nAudioFilename: track.wav\n",
        )
        .unwrap();
        std::fs::File::create(tmp.path().join("track.wav"))
            .unwrap()
            .set_len(MAX_SIDECAR_TOTAL_BYTES + 1)
            .unwrap();
        assert!(pack_local_osu_as_osz(&osu).is_err());
    }

    #[test]
    fn bounded_reader_enforces_actual_byte_limit() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("data");
        fs::write(&path, b"12345").unwrap();
        assert_eq!(read_file_bounded(&path, 5, "too large").unwrap(), b"12345");
        assert_eq!(
            read_file_bounded(&path, 4, "too large").unwrap_err(),
            "too large"
        );
    }

    #[test]
    fn packs_loose_osu_with_referenced_audio_and_named_samples() {
        let tmp = tempfile::tempdir().unwrap();
        let osu = tmp.path().join("song [Hard].osu");
        fs::write(
            &osu,
            "osu file format v14\n[General]\nAudioFilename: audio.mp3\n[Events]\n0,0,\"bg.jpg\",0,0\n[HitObjects]\n256,192,1000,1,0,0:0:0:0:custom.wav\n",
        )
        .unwrap();
        fs::write(tmp.path().join("audio.mp3"), b"MP3DATA").unwrap();
        fs::write(tmp.path().join("bg.jpg"), b"JPGDATA").unwrap();
        fs::write(tmp.path().join("custom.wav"), b"CUSTWAV").unwrap();
        fs::write(tmp.path().join("soft-hitclap2.wav"), b"CLAPWAV").unwrap();
        fs::write(tmp.path().join("unrelated.txt"), b"NOPE").unwrap();

        let packed = pack_local_osu_with_audio(&osu).unwrap();
        assert_eq!(
            packed.audio,
            Some(crate::timing_anlyz::canonical_local(&tmp.path().join("audio.mp3")).unwrap())
        );
        let (name, bytes, primary) = packed.archive;
        assert_eq!(name, "song [Hard].osz");
        assert_eq!(primary, "song [Hard].osu");
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut names = Vec::new();
        for i in 0..archive.len() {
            names.push(archive.by_index(i).unwrap().name().unwrap().into_owned());
        }
        assert!(names.contains(&"song [Hard].osu".to_string()));
        assert!(names.contains(&"audio.mp3".to_string()));
        assert!(names.contains(&"bg.jpg".to_string()));
        assert!(names.contains(&"custom.wav".to_string()));
        assert!(names.contains(&"soft-hitclap2.wav".to_string()));
        assert!(!names.contains(&"unrelated.txt".to_string()));
    }

    #[test]
    fn packs_same_audio_sibling_difficulties_and_their_backgrounds() {
        let tmp = tempfile::tempdir().unwrap();
        let hard = tmp.path().join("song [Hard].osu");
        let insane = tmp.path().join("song [Insane].osu");
        let other = tmp.path().join("other [Extra].osu");
        fs::write(
            &hard,
            "osu file format v14\n[General]\nAudioFilename: audio.mp3\n[Events]\n0,0,\"bg_hard.jpg\",0,0\n",
        )
        .unwrap();
        fs::write(
            &insane,
            "osu file format v14\n[General]\nAudioFilename: AUDIO.MP3\n[Events]\n0,0,\"bg_insane.jpg\",0,0\n[HitObjects]\n256,192,2000,1,0,0:0:0:0:insane.wav\n",
        )
        .unwrap();
        fs::write(
            &other,
            "osu file format v14\n[General]\nAudioFilename: different.mp3\n[Events]\n0,0,\"bg_other.jpg\",0,0\n",
        )
        .unwrap();
        fs::write(tmp.path().join("audio.mp3"), b"MP3").unwrap();
        fs::write(tmp.path().join("different.mp3"), b"OTHER").unwrap();
        fs::write(tmp.path().join("bg_hard.jpg"), b"BG1").unwrap();
        fs::write(tmp.path().join("bg_insane.jpg"), b"BG2").unwrap();
        fs::write(tmp.path().join("bg_other.jpg"), b"BG3").unwrap();
        fs::write(tmp.path().join("insane.wav"), b"WAV").unwrap();

        let packed = pack_local_osu_with_audio(&hard).unwrap();
        assert_eq!(
            packed.original_osu_digests,
            OsuDigests::from([
                (
                    "song [hard].osu".into(),
                    Sha256::digest(fs::read(&hard).unwrap()).into()
                ),
                (
                    "song [insane].osu".into(),
                    Sha256::digest(fs::read(&insane).unwrap()).into()
                ),
            ])
        );
        let (name, bytes, primary) = packed.archive;
        assert_eq!(name, "song [Hard].osz");
        assert_eq!(primary, "song [Hard].osu");
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut names = Vec::new();
        for i in 0..archive.len() {
            names.push(archive.by_index(i).unwrap().name().unwrap().into_owned());
        }
        assert!(names.contains(&"song [Hard].osu".to_string()));
        assert!(names.contains(&"song [Insane].osu".to_string()));
        assert!(names.contains(&"bg_hard.jpg".to_string()));
        assert!(names.contains(&"bg_insane.jpg".to_string()));
        assert!(names.contains(&"insane.wav".to_string()));
        assert!(!names.contains(&"other [Extra].osu".to_string()));
        assert!(!names.contains(&"bg_other.jpg".to_string()));
    }

    #[test]
    fn confines_local_beatmap_media_inside_songs_root() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let map_dir = songs.join("123 Map");
        fs::create_dir_all(&map_dir).unwrap();
        let bg = map_dir.join("bg.jpg");
        fs::write(&bg, b"img").unwrap();
        let outside = tmp.path().join("secret.txt");
        fs::write(&outside, b"secret").unwrap();

        assert!(
            resolve_local_beatmap_media(&songs.to_string_lossy(), &bg.to_string_lossy()).is_some()
        );
        assert!(
            resolve_local_beatmap_media(&songs.to_string_lossy(), &outside.to_string_lossy())
                .is_none()
        );
    }

    #[test]
    fn packs_slider_hold_and_unquoted_event_samples() {
        let tmp = tempfile::tempdir().unwrap();
        let osu = tmp.path().join("complex.osu");
        fs::write(
            &osu,
            "osu file format v14\n\
             [General]\nAudioFilename: audio.mp3\n\
             [Events]\n\
             0,0,unquoted_bg.jpg,0,0\n\
             5,500,0,event_fx.wav,80\n\
             [HitObjects]\n\
             100,192,1000,2,0,L|200:192,1,100,0|0,0:0|0:0,0:0:0:0:slider_custom.wav\n\
             64,192,2000,128,0,2500:0:0:0:0:hold_custom.wav\n",
        )
        .unwrap();
        fs::write(tmp.path().join("audio.mp3"), b"MP3").unwrap();
        fs::write(tmp.path().join("unquoted_bg.jpg"), b"JPG").unwrap();
        fs::write(tmp.path().join("event_fx.wav"), b"FX").unwrap();
        fs::write(tmp.path().join("slider_custom.wav"), b"SLIDER").unwrap();
        fs::write(tmp.path().join("hold_custom.wav"), b"HOLD").unwrap();

        let (_, bytes, _) = pack_local_osu_as_osz(&osu).unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut names = Vec::new();
        for i in 0..archive.len() {
            names.push(archive.by_index(i).unwrap().name().unwrap().into_owned());
        }
        assert!(names.contains(&"unquoted_bg.jpg".to_string()));
        assert!(names.contains(&"event_fx.wav".to_string()));
        assert!(names.contains(&"slider_custom.wav".to_string()));
        assert!(names.contains(&"hold_custom.wav".to_string()));
    }
}
